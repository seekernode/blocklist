//! The local HTTP server on 127.0.0.1. It serves the block screen (to the
//! block window and to redirected browser tabs) and the endpoints that screen
//! posts back to.

use std::{convert::Infallible, net::SocketAddr, sync::OnceLock};

use bytes::Bytes;
use http_body_util::{combinators::BoxBody, BodyExt, Full, Limited};
use hyper::{
    body::Incoming, header, server::conn::http1, service::service_fn, Method, Request, Response,
    StatusCode,
};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use tauri::AppHandle;
use tokio::net::{TcpListener, TcpStream};

use crate::backend::{self, Target};

/// The first free one is used.
const CANDIDATE_PORTS: [u16; 4] = [8787, 8788, 8789, 8790];
const MAX_BODY_BYTES: usize = 64 * 1024;
const PAC_PATH: &str = "/blocklist.pac";
pub const TOKEN_HEADER: &str = "x-block-list-token";

static PORT: OnceLock<u16> = OnceLock::new();
static STARTUP_ERROR: OnceLock<String> = OnceLock::new();
/// The block page is reachable from any web page, so requests that can mint a
/// pass carry a secret only a page we served knows.
static TOKEN: OnceLock<String> = OnceLock::new();

pub fn port() -> Option<u16> {
    PORT.get().copied()
}

pub fn startup_error() -> Option<String> {
    STARTUP_ERROR.get().cloned()
}

pub fn token() -> &'static str {
    TOKEN.get_or_init(|| uuid::Uuid::new_v4().to_string())
}

fn encode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

pub fn block_page_url(original_url: &str) -> Option<String> {
    Some(format!(
        "http://127.0.0.1:{}/blocked?url={}",
        port()?,
        encode(original_url)
    ))
}

pub fn app_block_page_url(bundle_id: &str, name: &str) -> Option<String> {
    Some(format!(
        "http://127.0.0.1:{}/blocked?app={}&name={}",
        port()?,
        encode(bundle_id),
        encode(name)
    ))
}

pub fn pac_script(port: u16) -> String {
    format!(
        r#"function FindProxyForURL(url, host) {{
  if (
    isPlainHostName(host) ||
    host === "localhost" ||
    shExpMatch(host, "*.local") ||
    shExpMatch(host, "127.*") ||
    shExpMatch(host, "10.*") ||
    shExpMatch(host, "172.16.*") ||
    shExpMatch(host, "192.168.*")
  ) {{
    return "DIRECT";
  }}
  return "PROXY 127.0.0.1:{port}; DIRECT";
}}
"#
    )
}

pub async fn start(app: AppHandle, data_dir: std::path::PathBuf) {
    let _ = token();
    #[cfg(debug_assertions)]
    let _ = std::fs::write(data_dir.join("debug-token"), token());
    for port in CANDIDATE_PORTS {
        match TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port))).await {
            Ok(listener) => {
                let _ = PORT.set(port);
                tracing::info!(port, "block screen server listening");
                crate::agent_route::publish_access(&data_dir, port);
                tokio::spawn(accept_loop(listener, app));
                return;
            }
            Err(error) => tracing::warn!(port, %error, "port busy, trying the next"),
        }
    }
    let message = format!(
        "Could not start the local block screen: ports {CANDIDATE_PORTS:?} are all in use."
    );
    tracing::error!("{message}");
    let _ = STARTUP_ERROR.set(message);
}

async fn accept_loop(listener: TcpListener, app: AppHandle) {
    loop {
        let (stream, _) = match listener.accept().await {
            Ok(conn) => conn,
            Err(error) => {
                tracing::warn!(%error, "accept failed");
                continue;
            }
        };
        let app = app.clone();
        tokio::spawn(async move {
            let service = service_fn(move |req| handle(req, app.clone()));
            if let Err(error) = http1::Builder::new()
                .preserve_header_case(true)
                .title_case_headers(true)
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await
            {
                tracing::debug!(%error, "connection ended with an error");
            }
        });
    }
}

type Body = BoxBody<Bytes, hyper::Error>;

/// Headers that describe a single hop and must not be forwarded upstream.
const HOP_BY_HOP: [&str; 8] = [
    "connection",
    "keep-alive",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

fn respond(status: StatusCode, content_type: &str, body: impl Into<Bytes>) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, "no-store, no-cache, must-revalidate")
        .body(
            Full::new(body.into())
                .map_err(|never| match never {})
                .boxed(),
        )
        .expect("static response parts are valid")
}

fn json_response(status: StatusCode, value: Value) -> Response<Body> {
    respond(status, "application/json; charset=utf-8", value.to_string())
}

fn query_param(req: &Request<Incoming>, key: &str) -> Option<String> {
    let query = req.uri().query()?;
    url::form_urlencoded::parse(query.as_bytes())
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.into_owned())
}

fn target_from_query(req: &Request<Incoming>) -> Option<Target> {
    if let Some(bundle_id) = query_param(req, "app").filter(|v| !v.is_empty()) {
        let name = query_param(req, "name").unwrap_or_else(|| bundle_id.clone());
        return Some(Target::App { bundle_id, name });
    }
    Some(Target::Site {
        url: query_param(req, "url").unwrap_or_default(),
    })
}

/// The `target` the block page posts back: a site's address or an app's bundle id.
fn target_from_body(body: &Value) -> Option<Target> {
    let raw = body.get("target")?;
    let value = raw
        .get("value")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let name = raw
        .get("name")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| value.clone());
    if raw.get("kind").and_then(Value::as_str) == Some("app") {
        Some(Target::App {
            bundle_id: value,
            name,
        })
    } else {
        Some(Target::Site { url: value })
    }
}

async fn read_json(req: Request<Incoming>) -> Result<Value, String> {
    let bytes = Limited::new(req.into_body(), MAX_BODY_BYTES)
        .collect()
        .await
        .map_err(|e| e.to_string())?
        .to_bytes();
    let value: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if !value.is_object() {
        return Err("Request body must be an object.".into());
    }
    Ok(value)
}

fn has_token(req: &Request<Incoming>) -> bool {
    req.method() == Method::POST
        && req
            .headers()
            .get(TOKEN_HEADER)
            .and_then(|v| v.to_str().ok())
            == Some(token())
}

/// `/agent/tools` lists the assistant's tools; `/agent/call` runs one
/// (`{ "name", "input" }`) as the outside caller. Release builds too.
async fn agent_route(req: Request<Incoming>, app: &AppHandle, path: &str) -> Response<Body> {
    use crate::agent_route as route;
    let allowed = req.method() == Method::POST
        && req
            .headers()
            .get(route::TOKEN_HEADER)
            .and_then(|v| v.to_str().ok())
            == Some(route::token());
    if !allowed {
        return json_response(
            StatusCode::FORBIDDEN,
            json!({ "error": "Missing or wrong agent token." }),
        );
    }
    let body = match read_json(req).await {
        Ok(body) => body,
        Err(error) => return json_response(StatusCode::BAD_REQUEST, json!({ "error": error })),
    };
    let request = if path == "/agent/tools" {
        json!({ "op": "tools" })
    } else {
        let Some(name) = body.get("name").and_then(Value::as_str) else {
            return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Name a tool." }));
        };
        json!({ "op": "call", "name": name, "input": body.get("input").cloned().unwrap_or(json!({})) })
    };
    match route::relay(app, request).await {
        Ok(result) => json_response(StatusCode::OK, result),
        Err(error) => json_response(StatusCode::SERVICE_UNAVAILABLE, json!({ "error": error })),
    }
}

pub fn block_page(app: &AppHandle, target: Option<Target>) -> Response<Body> {
    let html = backend::render_block_page(app, target);
    respond(StatusCode::OK, "text/html; charset=utf-8", html)
}

async fn handle(req: Request<Incoming>, app: AppHandle) -> Result<Response<Body>, Infallible> {
    if req.method() == Method::CONNECT {
        return Ok(handle_connect(req, &app).await);
    }
    if req.uri().scheme().is_some() {
        return Ok(handle_proxied(req, &app).await);
    }
    let path = req.uri().path().to_string();
    tracing::debug!(method = %req.method(), uri = %req.uri(), "request");

    let response = match path.as_str() {
        "/intervention/request" => {
            if !has_token(&req) {
                json_response(
                    StatusCode::FORBIDDEN,
                    json!({ "decision": "deny", "minutes": 0, "message": "Request rejected." }),
                )
            } else {
                match read_json(req).await {
                    Ok(body) => match target_from_body(&body) {
                        None => json_response(
                            StatusCode::BAD_REQUEST,
                            json!({ "decision": "deny", "minutes": 0, "message": "That request is missing a target." }),
                        ),
                        Some(target) => {
                            let reason = body
                                .get("reason")
                                .and_then(Value::as_str)
                                .unwrap_or_default();
                            json_response(
                                StatusCode::OK,
                                backend::request_access(&app, target, reason).await,
                            )
                        }
                    },
                    Err(error) => {
                        tracing::warn!(%error, "intervention request unreadable");
                        json_response(
                            StatusCode::BAD_REQUEST,
                            json!({ "decision": "deny", "minutes": 0, "message": "That request could not be read." }),
                        )
                    }
                }
            }
        }
        "/intervention/open" => {
            if !has_token(&req) {
                json_response(
                    StatusCode::FORBIDDEN,
                    json!({ "ok": false, "message": "Request rejected." }),
                )
            } else {
                match read_json(req).await {
                    Ok(body) => {
                        let opened = match target_from_body(&body) {
                            Some(target) => backend::open_unblocked_app(&app, target),
                            None => false,
                        };
                        let message = if opened {
                            ""
                        } else {
                            "This app is still blocked. Its pass may have ended."
                        };
                        json_response(StatusCode::OK, json!({ "ok": opened, "message": message }))
                    }
                    Err(error) => json_response(
                        StatusCode::BAD_REQUEST,
                        json!({ "ok": false, "message": format!("Could not open it: {error}") }),
                    ),
                }
            }
        }
        "/intervention/dismiss" => {
            if !has_token(&req) {
                json_response(StatusCode::FORBIDDEN, json!({ "ok": false }))
            } else {
                crate::windows::close_block_window(&app);
                json_response(StatusCode::OK, json!({ "ok": true }))
            }
        }
        "/agent/tools" | "/agent/call" => agent_route(req, &app, &path).await,
        #[cfg(debug_assertions)]
        "/debug/ipc" | "/debug/enforce" => debug_route(req, &app, &path).await,
        "/blocked" => {
            let target = target_from_query(&req);
            block_page(&app, target)
        }
        "/preview" => block_page(
            &app,
            Some(Target::Site {
                url: "https://example.com/".into(),
            }),
        ),
        PAC_PATH => respond(
            StatusCode::OK,
            "application/x-ns-proxy-autoconfig",
            pac_script(port().unwrap_or(CANDIDATE_PORTS[0])),
        ),
        _ => respond(
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            "Not found",
        ),
    };
    Ok(response)
}

/// Debug builds only, and only for a caller holding the session token (it is
/// written to `debug-token` in the data dir): drives IPC channels and the app
/// watcher from the shell, so behaviour can be tested without the UI.
#[cfg(debug_assertions)]
async fn debug_route(req: Request<Incoming>, app: &AppHandle, path: &str) -> Response<Body> {
    if !has_token(&req) {
        return json_response(StatusCode::FORBIDDEN, json!({ "error": "token" }));
    }
    let body = match read_json(req).await {
        Ok(body) => body,
        Err(error) => return json_response(StatusCode::BAD_REQUEST, json!({ "error": error })),
    };
    if path == "/debug/enforce" {
        let bundle_id = body
            .get("bundleId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let name = body
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(&bundle_id)
            .to_string();
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            crate::watcher::enforce(&handle, crate::mac::apps::FrontApp { bundle_id, name })
        });
        return json_response(StatusCode::OK, json!({ "ok": true }));
    }
    let channel = body
        .get("channel")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let args = body
        .get("args")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    match crate::ipc::call(app.clone(), channel, args).await {
        Ok(value) => json_response(StatusCode::OK, json!({ "ok": value })),
        Err(error) => json_response(StatusCode::OK, json!({ "error": error })),
    }
}

fn split_authority(authority: &str) -> (String, u16) {
    match authority.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() => {
            let host = host
                .trim_start_matches('[')
                .trim_end_matches(']')
                .to_string();
            (host, port.parse().ok().filter(|p| *p > 0).unwrap_or(443))
        }
        _ => (
            authority
                .trim_start_matches('[')
                .trim_end_matches(']')
                .to_string(),
            443,
        ),
    }
}

/// HTTPS arrives as CONNECT. A blocked host is refused outright: the tunnel
/// cannot be intercepted without a trusted certificate, so the browser shows
/// its own error page (and often retries over http://, which gets the screen).
/// A host with a path-scoped exception is let through; see `decision::match_host`.
async fn handle_connect(req: Request<Incoming>, app: &AppHandle) -> Response<Body> {
    let authority = req
        .uri()
        .authority()
        .map(|a| a.to_string())
        .unwrap_or_default();
    let (host, port) = split_authority(&authority);
    if host.is_empty() {
        return respond(StatusCode::BAD_REQUEST, "text/plain", "Missing host.");
    }
    if backend::match_host(app, &host) {
        tracing::info!(host, "refused tunnel to blocked host");
        return respond(
            StatusCode::FORBIDDEN,
            "text/plain",
            "Blocked by Block List.",
        );
    }
    // Connect first, so an unreachable host is a proxy error the browser can
    // name rather than an accepted tunnel that closes at once.
    let mut upstream = match TcpStream::connect((host.as_str(), port)).await {
        Ok(stream) => stream,
        Err(error) => {
            tracing::debug!(host, %error, "tunnel upstream unreachable");
            return respond(
                StatusCode::BAD_GATEWAY,
                "text/plain",
                "Upstream unreachable.",
            );
        }
    };
    tokio::spawn(async move {
        let upgraded = match hyper::upgrade::on(req).await {
            Ok(upgraded) => upgraded,
            Err(error) => {
                tracing::debug!(%error, "tunnel upgrade failed");
                return;
            }
        };
        let _ = tokio::io::copy_bidirectional(&mut TokioIo::new(upgraded), &mut upstream).await;
    });
    Response::builder()
        .status(StatusCode::OK)
        .header("Proxy-Agent", "Block List")
        .body(
            Full::new(Bytes::new())
                .map_err(|never| match never {})
                .boxed(),
        )
        .expect("static response parts are valid")
}

/// Plain http:// through the proxy: a blocked address gets the block screen,
/// anything else is forwarded untouched.
async fn handle_proxied(req: Request<Incoming>, app: &AppHandle) -> Response<Body> {
    let target = req.uri().to_string();
    if backend::match_url(app, &target).is_some() {
        return block_page(app, Some(Target::Site { url: target }));
    }
    match forward(req).await {
        Ok(response) => response,
        Err(error) => {
            tracing::warn!(%error, target, "upstream request failed");
            respond(
                StatusCode::BAD_GATEWAY,
                "text/plain; charset=utf-8",
                "Upstream request failed.",
            )
        }
    }
}

async fn forward(mut req: Request<Incoming>) -> Result<Response<Body>, String> {
    let uri = req.uri().clone();
    let host = uri.host().ok_or("no host")?.to_string();
    let port = uri.port_u16().unwrap_or(80);
    for name in HOP_BY_HOP {
        req.headers_mut().remove(name);
    }
    let path = uri.path_and_query().map(|p| p.as_str()).unwrap_or("/");
    *req.uri_mut() = path
        .parse()
        .map_err(|e: hyper::http::uri::InvalidUri| e.to_string())?;

    let stream = TcpStream::connect((host.as_str(), port))
        .await
        .map_err(|e| e.to_string())?;
    let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|e| e.to_string())?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    let response = sender.send_request(req).await.map_err(|e| e.to_string())?;
    Ok(response.map(|body| body.boxed()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_authorities() {
        assert_eq!(
            split_authority("example.com:8443"),
            ("example.com".into(), 8443)
        );
        assert_eq!(split_authority("example.com"), ("example.com".into(), 443));
        assert_eq!(split_authority("[::1]:80"), ("::1".into(), 80));
    }

    #[test]
    fn pac_sends_local_traffic_direct() {
        let pac = pac_script(8788);
        assert!(pac.contains("PROXY 127.0.0.1:8788; DIRECT"));
        assert!(pac.contains("192.168.*"));
    }
}
