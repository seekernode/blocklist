//! The single `ipc` command. The screens call channels by name; this maps
//! each channel to the backend. Channels
//! for the AI parts ("agent:*", "ai:*", "breaks:negotiate") never reach here:
//! the bridge answers them in the UI layer.

use serde_json::{json, Value};
use tauri::AppHandle;
use tauri_plugin_autostart::ManagerExt;

use blocklist_core::commands::Caller;

use crate::backend;

fn arg(args: &[Value], index: usize) -> Value {
    args.get(index).cloned().unwrap_or(Value::Null)
}

/// The assistant's channels take the caller as their last argument: "outside"
/// when the tool runner is serving the agent route, else the assistant.
fn caller(args: &[Value], index: usize) -> Caller {
    backend::parse_caller(arg(args, index).as_str().unwrap_or("assistant"))
}

fn login_item(app: &AppHandle) -> Value {
    let enabled = app.autolaunch().is_enabled().unwrap_or(false);
    json!({ "openAtLogin": enabled, "requiresApproval": false })
}

#[tauri::command]
pub async fn ipc(
    app: AppHandle,
    webview: tauri::Webview,
    channel: String,
    args: Vec<Value>,
) -> Result<Value, String> {
    // The break page's sign that it drew the break, for the break watchdog.
    if channel == "breaks:screenReady" {
        crate::break_watchdog::reported(webview.label());
        return Ok(Value::Null);
    }
    call(app, channel, args).await
}

/// A channel call with no calling window, as from the debug endpoint.
pub async fn call(app: AppHandle, channel: String, args: Vec<Value>) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let result = dispatch(&app, &channel, &args).await;
    match &result {
        Ok(_) => tracing::debug!(channel, ms = started.elapsed().as_millis() as u64, "ipc"),
        Err(error) => tracing::warn!(channel, %error, "ipc failed"),
    }
    result
}

async fn dispatch(app: &AppHandle, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "app:getInfo" => Ok(json!({
            "name": "Block List",
            "version": app.package_info().version.to_string(),
            "environment": if cfg!(debug_assertions) { "development" } else { "production" },
        })),
        "app:getLoginItem" => Ok(login_item(app)),
        "app:setLoginItem" => {
            let Some(enabled) = arg(args, 0).as_bool() else {
                return Err("Open at login must be true or false.".into());
            };
            let launcher = app.autolaunch();
            let outcome = if enabled {
                launcher.enable()
            } else {
                launcher.disable()
            };
            outcome.map_err(|e| e.to_string())?;
            tracing::info!(enabled, "open at login changed");
            Ok(login_item(app))
        }
        "log:write" => {
            let input = arg(args, 0);
            let message = input
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or_default();
            match input.get("level").and_then(Value::as_str) {
                Some("error") => tracing::error!(target: "ui", "{message}"),
                Some("warn") => tracing::warn!(target: "ui", "{message}"),
                _ => tracing::info!(target: "ui", "{message}"),
            }
            Ok(Value::Null)
        }
        "app:getProjectPath" => Ok(json!(env!("CARGO_MANIFEST_DIR"))),
        "window:openSettings" => {
            let section = arg(args, 0).as_str().map(str::to_string);
            let handle = app.clone();
            app.run_on_main_thread(move || crate::windows::open_settings(&handle, section))
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "window:closeHeadsUp" => {
            crate::windows::close_heads_up(app);
            Ok(Value::Null)
        }
        "window:closeSettings" => {
            crate::windows::close_settings(app);
            Ok(Value::Null)
        }

        "blocklist:getState" => Ok(backend::state(app)),
        "blocklist:run" => backend::run_command(app, arg(args, 0), Caller::User).await.map(
            |r| json!({ "state": backend::state(app), "summary": r.summary, "listId": r.list_id }),
        ),
        "blocklist:getHistory" => Ok(backend::grant_history(app)),
        "blocklist:listApps" => Ok(json!(backend::installed_apps(app).await)),
        "blocklist:checkUrl" => Ok(json!(arg(args, 0)
            .as_str()
            .is_some_and(|url| backend::match_url(app, url).is_some()))),

        "commands:execute" => Ok(json!(
            backend::execute(app, arg(args, 0), caller(args, 1)).await
        )),
        "intervention:requestPass" => {
            backend::request_pass(app, &arg(args, 0), caller(args, 1)).await
        }
        "outside:answer" => crate::agent_route::answer(&arg(args, 0)).map(|_| Value::Null),
        "commands:log" => Ok(backend::action_log(app)),

        "intervention:aiAnswer" => crate::ai_bridge::answer(&arg(args, 0)).map(|_| Value::Null),
        "claude:run" => crate::ai_host::run_claude(&arg(args, 0)).await,
        "claude:locate" => Ok(json!(crate::ai_host::locate_claude()
            .await
            .map(|p| p.display().to_string()))),
        "secrets:read" => Ok(crate::ai_host::read_keys()),
        "secrets:write" => crate::ai_host::write_keys(&arg(args, 0)).map(|_| Value::Null),
        "aiStore:read" => Ok(backend::read_file(app, "ai-providers.json")),
        "aiStore:write" => backend::write_file(app, "ai-providers.json", &arg(args, 0)),
        "commands:state" | "agent:stateView" => Ok(backend::agent_state_view(app)),
        "breaks:get" => Ok(crate::breaks::view(app)),
        "breaks:negotiationInput" => Ok(crate::breaks::negotiation_input(app)),
        "breaks:applyNegotiated" => {
            let input = arg(args, 0);
            let kind = serde_json::from_value(input.get("kind").cloned().unwrap_or(Value::Null))
                .map_err(|e| e.to_string())?;
            let action = input
                .get("action")
                .and_then(Value::as_str)
                .unwrap_or("deny");
            let minutes = input.get("minutes").and_then(Value::as_f64).unwrap_or(0.0);
            crate::breaks::apply_negotiated(app, kind, action, minutes)?;
            Ok(Value::Null)
        }

        "nativeTheme:getInfo"
        | "nativeTheme:getShouldUseDarkColors"
        | "nativeTheme:getThemeSource" => Err(format!("{channel} is answered in the UI layer")),
        other => Err(format!("Unknown channel: {other}")),
    }
}
