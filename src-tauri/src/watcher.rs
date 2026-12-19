//! Keeps blocked apps off the screen. AppKit reports every app activation;
//! when a blocked app comes to the front it is hidden and the block screen
//! goes over it. A one-second check backs that up, for the cases no
//! activation fires (a pass expiring while the app is in front, a swipe back
//! into a full-screen Space where the app was already active). While a break
//! is up, any other app coming to the front brings the break screen back.

use std::time::Duration;

use tauri::AppHandle;

use crate::{backend, mac::apps::FrontApp};

const BACKSTOP_INTERVAL: Duration = Duration::from_secs(1);
/// Re-checks schedules so the screens' "Active" labels change on their own.
const SCHEDULE_TICK: Duration = Duration::from_secs(30);

pub fn start(app: &AppHandle) {
    let handle = app.clone();
    crate::mac::apps::observe_activations(move |front| enforce(&handle, front));

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(BACKSTOP_INTERVAL);
        loop {
            tick.tick().await;
            let inner = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if let Some(front) = crate::mac::apps::frontmost_app() {
                    enforce(&inner, front);
                }
            });
        }
    });

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(SCHEDULE_TICK);
        let mut last = String::new();
        loop {
            tick.tick().await;
            let signature = backend::schedule_signature(&handle);
            if signature != last {
                if !last.is_empty() {
                    backend::broadcast_state(&handle);
                }
                last = signature;
            }
        }
    });
}

fn own_bundle_id(app: &AppHandle) -> &str {
    &app.config().identifier
}

/// Hides a blocked front app and shows the block screen. Main thread only.
pub fn enforce(app: &AppHandle, front: FrontApp) {
    // While the block screen has focus this app is in front, so this only
    // fires when a blocked app has genuinely come back.
    if front.bundle_id == own_bundle_id(app) {
        return;
    }
    // A swipe to another Space or full-screen app activates that app and
    // leaves the break behind it; the break takes the screen back.
    if crate::windows::is_break_open(app) {
        crate::windows::open_break_windows(app);
        tracing::info!(app = %front.name, "re-raised the break screen");
        return;
    }
    if !backend::is_enabled(app) {
        return;
    }
    if backend::match_app(app, &front.bundle_id).is_none() {
        return;
    }
    let Some(url) = crate::server::app_block_page_url(&front.bundle_id, &front.name) else {
        tracing::warn!(
            "block screen server not running; cannot block {}",
            front.name
        );
        return;
    };
    let hidden = crate::mac::apps::hide_app(&front.bundle_id);
    let reraise = crate::windows::is_block_window_open(app);
    crate::windows::open_block_window(app, &url);
    if reraise {
        tracing::info!(app = %front.name, "re-raised the block screen");
    } else {
        tracing::info!(app = %front.name, bundle_id = %front.bundle_id, hidden, "blocked app");
    }
}
