//! A Granola-style pop-up shortly before a scheduled list starts blocking, so
//! there's time to wrap up. The rules (when, and once per start) are in core.

use blocklist_core::heads_up::{HeadsUpTracker, UpcomingBlock};
use serde_json::{json, Value};
use tauri::AppHandle;

/// Lead times are whole minutes, so checking every 10 s is close enough.
const CHECK_MS: u64 = 10_000;

/// What the pop-up page shows: one line naming every list that starts, and when.
pub fn payload(blocks: &[UpcomingBlock]) -> Value {
    let names: Vec<&str> = blocks.iter().map(|b| b.name.as_str()).collect();
    let starts_at_ms = blocks.iter().map(|b| b.starts_at_ms).min().unwrap_or_default();
    json!({ "names": names, "startsAtMs": starts_at_ms })
}

pub fn start(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tracker = HeadsUpTracker::default();
        // When the pop-up on screen is due to close: the block it warns about starts.
        let mut showing_until: Option<i64> = None;
        let mut tick = tokio::time::interval(std::time::Duration::from_millis(CHECK_MS));
        loop {
            tick.tick().await;
            let now = crate::backend::now();
            let now_ms = now.timestamp_millis();
            if showing_until.is_some_and(|until| now_ms >= until) {
                showing_until = None;
                crate::windows::close_heads_up(&handle);
            }
            let upcoming = crate::backend::upcoming_blocks(&handle, &now);
            let fresh = tracker.take_new(&upcoming, now_ms);
            if fresh.is_empty() {
                continue;
            }
            for block in &fresh {
                tracing::info!(list = block.name, starts_at_ms = block.starts_at_ms, "heads-up");
            }
            let payload = payload(&fresh);
            showing_until = payload["startsAtMs"].as_i64();
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || crate::windows::open_heads_up(&app, &payload));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(name: &str, at: i64) -> UpcomingBlock {
        UpcomingBlock { list_id: name.into(), name: name.into(), starts_at_ms: at }
    }

    #[test]
    fn payload_names_every_list_and_the_soonest_start() {
        let p = payload(&[block("Social", 300_000), block("News", 240_000)]);
        assert_eq!(p, json!({ "names": ["Social", "News"], "startsAtMs": 240_000 }));
    }
}
