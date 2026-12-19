//! Asks the UI layer to run the AI parts of a pass request. The negotiator
//! and the AI check stay TypeScript (they use the AI SDK and the provider
//! settings the screens manage), so Rust sends `ai:request` to the main
//! window and waits for `intervention:aiAnswer`. No window or no answer in time reads as
//! "the AI is unavailable", which the core turns into the fallback reason pass.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};

use blocklist_core::intervention::{AiAnswer, AiRequest};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

const TIMEOUT: Duration = Duration::from_secs(90);

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static PENDING: Mutex<Option<HashMap<u64, oneshot::Sender<AiAnswer>>>> = Mutex::new(None);

fn unavailable(problem: &str) -> AiAnswer {
    AiAnswer::Negotiated {
        verdict: None,
        problem: problem.into(),
        note: String::new(),
    }
}

pub async fn ask(app: &AppHandle, request: &AiRequest) -> AiAnswer {
    if app.get_webview_window("main").is_none() {
        return unavailable("The AI runs in the main window, which is closed.");
    }
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let (sender, receiver) = oneshot::channel();
    PENDING
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(id, sender);

    if let Err(error) = app.emit_to(
        "main",
        "ai:request",
        json!({ "id": id, "request": request }),
    ) {
        PENDING.lock().unwrap().as_mut().map(|p| p.remove(&id));
        tracing::warn!(%error, "could not reach the main window for AI");
        return unavailable("The AI could not be reached.");
    }
    tracing::info!(id, "asked the UI layer for an AI verdict");
    match tokio::time::timeout(TIMEOUT, receiver).await {
        Ok(Ok(answer)) => answer,
        _ => {
            PENDING.lock().unwrap().as_mut().map(|p| p.remove(&id));
            tracing::warn!(id, "no AI verdict in time");
            unavailable("The AI took too long to answer.")
        }
    }
}

/// The `ai:answer` channel.
pub fn answer(input: &Value) -> Result<(), String> {
    let id = input
        .get("id")
        .and_then(Value::as_u64)
        .ok_or("Missing id.")?;
    let answer: AiAnswer =
        serde_json::from_value(input.get("answer").cloned().unwrap_or(Value::Null))
            .map_err(|e| e.to_string())?;
    let sender = PENDING
        .lock()
        .unwrap()
        .as_mut()
        .and_then(|p| p.remove(&id))
        .ok_or("No such request; it may have timed out.")?;
    let _ = sender.send(answer);
    Ok(())
}
