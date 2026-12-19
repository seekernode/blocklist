//! The agent route: lets a local agent (the `scripts/blocklist` CLI, its MCP
//! server) use the in-app assistant's tools on the running app. The tools and
//! their runner are TypeScript in the main window, so a call is relayed there
//! as `outside:call` and answered on `outside:answer`; the runner executes it
//! through the same channels the assistant uses, as the outside caller, so the
//! core's outside rule applies. Access needs the token in `agent-access.json`
//! in the data dir, readable only by the user.

use std::{
    collections::HashMap,
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::Duration,
};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

pub const TOKEN_HEADER: &str = "x-block-list-agent-token";
pub const ACCESS_FILE: &str = "agent-access.json";
/// Longer than the AI bridge's 90 s, since a pass request may wait on the negotiator.
const TIMEOUT: Duration = Duration::from_secs(150);

static TOKEN: OnceLock<String> = OnceLock::new();
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static PENDING: Mutex<Pending> = Mutex::new(None);

/// Separate from the block page's token, which is embedded in pages a browser shows.
pub fn token() -> &'static str {
    TOKEN.get_or_init(|| uuid::Uuid::new_v4().to_string())
}

/// Writes where and how to reach the route, owner-only. Replaced on every launch.
pub fn publish_access(data_dir: &Path, port: u16) {
    let path = data_dir.join(ACCESS_FILE);
    let _ = std::fs::remove_file(&path);
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
        .and_then(|mut file| {
            file.write_all(
                json!({ "port": port, "token": token() })
                    .to_string()
                    .as_bytes(),
            )
        });
    if let Err(error) = written {
        tracing::error!(%error, "could not write the agent access file");
    }
}

type Pending = Option<HashMap<u64, oneshot::Sender<Result<Value, String>>>>;

fn pending() -> std::sync::MutexGuard<'static, Pending> {
    PENDING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `op` is "tools" (the catalogue) or "call" (with `name` and `input`).
pub async fn relay(app: &AppHandle, request: Value) -> Result<Value, String> {
    if app.get_webview_window("main").is_none() {
        return Err("The assistant's tools run in the main window, which is closed.".into());
    }
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let (sender, receiver) = oneshot::channel();
    pending()
        .get_or_insert_with(HashMap::new)
        .insert(id, sender);

    let mut payload = request;
    payload["id"] = json!(id);
    if let Err(error) = app.emit_to("main", "outside:call", payload) {
        pending().as_mut().map(|p| p.remove(&id));
        return Err(format!("Could not reach the main window: {error}"));
    }
    match tokio::time::timeout(TIMEOUT, receiver).await {
        Ok(Ok(result)) => result,
        _ => {
            pending().as_mut().map(|p| p.remove(&id));
            Err("The app took too long to answer.".into())
        }
    }
}

/// The `outside:answer` channel: `{ id, result }` or `{ id, error }`.
pub fn answer(input: &Value) -> Result<(), String> {
    let id = input
        .get("id")
        .and_then(Value::as_u64)
        .ok_or("Missing id.")?;
    let result = match input.get("error").and_then(Value::as_str) {
        Some(error) => Err(error.to_string()),
        None => Ok(input.get("result").cloned().unwrap_or(Value::Null)),
    };
    let sender = pending()
        .as_mut()
        .and_then(|p| p.remove(&id))
        .ok_or("No such call; it may have timed out.")?;
    let _ = sender.send(result);
    Ok(())
}
