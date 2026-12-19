//! The browser watcher: polls the front tab of every running scriptable
//! browser and sends a blocked site to the block screen. Front-app blocking
//! is in `watcher.rs`.
//!
//! The first read after starting is what makes macOS show its Automation
//! consent prompt, which blocks until answered. So the first poll gets a long
//! timeout and is triggered by the user turning blocking on; steady-state
//! polls get a short one and back off when they fail.

use std::{
    collections::BTreeSet,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};

use tauri::AppHandle;

use crate::{backend, browser};

const POLL_INTERVAL: Duration = Duration::from_secs(1);
const MAX_BACKOFF: Duration = Duration::from_secs(15);
/// Long enough to read and answer the consent prompt.
const CONSENT_TIMEOUT: Duration = Duration::from_secs(120);
const POLL_TIMEOUT: Duration = Duration::from_secs(5);
const CONSENT_PENDING: &str = "macOS is waiting for permission to control your browser. Answer the Automation prompt, or grant it in System Settings → Privacy & Security → Automation.";

static RUNNING: AtomicBool = AtomicBool::new(false);
/// Bumped on every start, so a loop left over from before a quick off-and-on
/// sees it is stale and exits instead of polling alongside the new one.
static GENERATION: AtomicU64 = AtomicU64::new(0);
static AUTOMATION_ERROR: Mutex<Option<String>> = Mutex::new(None);

pub fn automation_error() -> Option<String> {
    AUTOMATION_ERROR.lock().unwrap().clone()
}

fn set_automation_error(app: &AppHandle, next: Option<String>) {
    let mut current = AUTOMATION_ERROR.lock().unwrap();
    if *current == next {
        return;
    }
    *current = next;
    drop(current);
    backend::broadcast_state(app);
}

fn host_of(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    matches!(parsed.scheme(), "http" | "https").then(|| parsed.host_str().map(str::to_string))?
}

pub fn start(app: &AppHandle) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    tracing::info!("watching browser tabs");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut primed = false;
        let mut failures: u32 = 0;
        let mut last_error: Option<String> = None;
        let mut denied: BTreeSet<&'static str> = BTreeSet::new();

        while RUNNING.load(Ordering::SeqCst) && GENERATION.load(Ordering::SeqCst) == generation {
            match browser::read_tabs(if primed {
                POLL_TIMEOUT
            } else {
                CONSENT_TIMEOUT
            })
            .await
            {
                Ok(tabs) => {
                    for tab in tabs {
                        if tab.denied {
                            denied.insert(tab.browser.name);
                            continue;
                        }
                        denied.remove(tab.browser.name);
                        let Some(host) = host_of(&tab.url) else {
                            continue;
                        };
                        if backend::match_url(&app, &tab.url).is_none() {
                            continue;
                        }
                        let Some(target) = crate::server::block_page_url(&tab.url) else {
                            continue;
                        };
                        match browser::set_tab_url(tab.browser, &target).await {
                            Ok(()) => {
                                tracing::info!(host, browser = tab.browser.name, "blocked site")
                            }
                            Err(error) => {
                                tracing::warn!(%error, browser = tab.browser.name, "could not redirect")
                            }
                        }
                    }
                    failures = 0;
                    last_error = None;
                    let message = (!denied.is_empty()).then(|| {
                        format!(
                            "Block List needs permission to control {}. Grant it in System Settings → Privacy & Security → Automation.",
                            denied.iter().copied().collect::<Vec<_>>().join(", ")
                        )
                    });
                    set_automation_error(&app, message);
                }
                Err(error) => {
                    failures += 1;
                    if matches!(error, browser::ScriptError::Timeout) {
                        set_automation_error(&app, Some(CONSENT_PENDING.into()));
                    }
                    let text = error.to_string();
                    if last_error.as_deref() != Some(&text) {
                        tracing::warn!(error = %text, "browser poll failed");
                        last_error = Some(text);
                    }
                }
            }
            primed = true;
            let delay = if failures == 0 {
                POLL_INTERVAL
            } else {
                (POLL_INTERVAL * 2u32.saturating_pow(failures)).min(MAX_BACKOFF)
            };
            tokio::time::sleep(delay).await;
        }
    });
}

pub fn stop(app: &AppHandle) {
    if !RUNNING.swap(false, Ordering::SeqCst) {
        return;
    }
    set_automation_error(app, None);
    tracing::info!("stopped watching browser tabs");
}
