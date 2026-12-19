//! The break clock's runtime: samples activity, ticks the core
//! `BreakRuntime` every second, and carries out what it reports: break
//! screens, the warning notification, saving, broadcasts and the menu-bar
//! item.

use std::sync::{Mutex, MutexGuard, OnceLock};

use blocklist_core::{
    breaks::{
        self, ActivityInput, ActivitySignals, BreakEdit, BreakEvent, BreakKind, BreakRuntime,
        BreakUpdate,
    },
    schedule::is_schedule_active,
};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

use crate::{backend, mac::activity, store::Store};

const FILE: &str = "breaks.json";
const TICK_MS: u64 = 1_000;
const SAMPLE_MS: i64 = 5_000;

struct Runtime {
    store: Store,
    core: BreakRuntime,
    signals: ActivitySignals,
    idle_seconds: f64,
    idle_sampled_ms: i64,
    locked: bool,
    sampling: bool,
    last_sample_ms: i64,
}

static RUNTIME: OnceLock<Mutex<Runtime>> = OnceLock::new();

/// Loads `breaks.json`. Call once, before `start`.
pub fn init(store: Store) {
    let raw = store.read_raw(FILE).unwrap_or(Value::Null);
    let settings = breaks::sanitize_break_settings(raw.get("settings").unwrap_or(&Value::Null));
    let log = breaks::sanitize_break_log(raw.get("log").unwrap_or(&Value::Null));
    let _ = RUNTIME.set(Mutex::new(Runtime {
        store,
        core: BreakRuntime::new(settings, log),
        signals: ActivitySignals::default(),
        idle_seconds: 0.0,
        idle_sampled_ms: 0,
        locked: false,
        sampling: false,
        last_sample_ms: 0,
    }));
}

fn runtime() -> MutexGuard<'static, Runtime> {
    RUNTIME
        .get()
        .expect("breaks::init runs before anything asks for breaks")
        .lock()
        .unwrap_or_else(|p| p.into_inner())
}

fn now_ms() -> i64 {
    backend::now().timestamp_millis()
}

fn view_of(rt: &Runtime) -> Value {
    serde_json::to_value(rt.core.view(&backend::now())).unwrap_or(Value::Null)
}

pub fn view(_app: &AppHandle) -> Value {
    view_of(&runtime())
}

fn kind_words(kind: BreakKind) -> &'static str {
    match kind {
        BreakKind::Eye => "eye break",
        BreakKind::Long => "long break",
    }
}

fn on_main(app: &AppHandle, f: impl FnOnce(&AppHandle) + Send + 'static) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || f(&handle));
}

fn broadcast(app: &AppHandle, rt: &Runtime) {
    let view = view_of(rt);
    let _ = app.emit("breaks:updated", view.clone());
    let now = now_ms();
    on_main(app, move |app| crate::tray::update(app, &view, now));
}

fn handle_event(app: &AppHandle, rt: &Runtime, event: &BreakEvent, now_ms: i64) {
    match event {
        BreakEvent::Warn { kind, ends_at_ms } => {
            let seconds = ((ends_at_ms - now_ms) as f64 / 1000.0).round().max(1.0);
            let title = format!(
                "{} break in {seconds} seconds",
                if *kind == BreakKind::Eye {
                    "Eye"
                } else {
                    "Long"
                }
            );
            let duration = rt.core.settings.timing(*kind).duration_seconds;
            let body = format!(
                "{} away from the screen.",
                breaks::describe_seconds(duration)
            );
            if let Err(error) = app.notification().builder().title(title).body(body).show() {
                tracing::warn!(%error, "could not show the break warning");
            }
        }
        BreakEvent::CancelWarning => {}
        BreakEvent::Hold { kind, reason } => {
            tracing::info!(kind = kind_words(*kind), reason, "holding break")
        }
        BreakEvent::Start { kind, .. } => {
            tracing::info!(kind = kind_words(*kind), "starting break");
            crate::windows::set_break_wanted(true);
            on_main(app, crate::windows::open_break_windows);
        }
        BreakEvent::End { kind, outcome, .. } => {
            tracing::info!(kind = kind_words(*kind), outcome = ?outcome, "break ended");
            crate::windows::set_break_wanted(false);
            on_main(app, crate::windows::close_break_windows);
        }
    }
}

/// Carries out what the core reported: side effects, saving, broadcasting.
fn carry_out(app: &AppHandle, rt: &mut Runtime, update: BreakUpdate, now_ms: i64) {
    for event in &update.events {
        handle_event(app, rt, event, now_ms);
    }
    if rt.core.dirty {
        rt.core.dirty = false;
        let body = json!({ "settings": rt.core.settings, "log": rt.core.log });
        if let Err(error) = rt.store.write(FILE, &body) {
            tracing::error!(%error, "could not save breaks");
        }
    }
    if update.broadcast {
        broadcast(app, rt);
    }
}

async fn sample() {
    let assertions = activity::pmset_assertions().await;
    let (video, call) = breaks::classify_assertions(&breaks::parse_display_assertions(&assertions));
    let front = crate::mac::apps::frontmost_app();
    let signals = ActivitySignals {
        video,
        call,
        focus: activity::focus_on(),
        front_bundle_id: front.as_ref().map(|f| f.bundle_id.clone()),
        front_name: front.map(|f| f.name),
    };
    let mut rt = runtime();
    rt.signals = signals;
    rt.idle_seconds = activity::idle_seconds();
    rt.idle_sampled_ms = now_ms();
    rt.sampling = false;
}

fn step(app: &AppHandle) {
    let now = now_ms();
    let mut rt = runtime();
    if rt.core.settings.enabled && !rt.sampling && now - rt.last_sample_ms >= SAMPLE_MS {
        rt.last_sample_ms = now;
        rt.sampling = true;
        tauri::async_runtime::spawn(sample());
    }
    let idle = if rt.idle_seconds > 0.0 {
        rt.idle_seconds + (now - rt.idle_sampled_ms) as f64 / 1000.0
    } else {
        rt.idle_seconds
    };
    let input = ActivityInput {
        idle_seconds: idle,
        locked: rt.locked,
        hold_reason: breaks::hold_reason(&rt.core.settings, &rt.signals),
        in_hours: is_schedule_active(&rt.core.settings.schedule, &backend::now()),
    };
    let update = rt.core.step(&input, now);
    carry_out(app, &mut rt, update, now);
}

pub fn start(app: &AppHandle) {
    {
        let rt = runtime();
        crate::windows::set_break_windows_hidden(app, rt.core.settings.hide_from_screen_sharing);
        tracing::info!(enabled = rt.core.settings.enabled, "break service started");
        broadcast(app, &rt);
    }
    crate::mac::activity::watch_lock_state(|locked| runtime().locked = locked);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_millis(TICK_MS));
        loop {
            tick.tick().await;
            step(&handle);
        }
    });
}

/// Runs a break edit the command layer accepted. Returns whether anything changed.
pub fn apply_edit(app: &AppHandle, edit: &BreakEdit) -> Result<bool, String> {
    let now = backend::now();
    let mut rt = runtime();
    let change = rt.core.apply_command(edit, &now)?;
    if edit.is_settings_edit() {
        crate::windows::set_break_windows_hidden(app, rt.core.settings.hide_from_screen_sharing);
    }
    carry_out(app, &mut rt, change.update, now.timestamp_millis());
    Ok(change.changed)
}

/// What the TypeScript break negotiator needs to judge a request.
pub fn negotiation_input(_app: &AppHandle) -> Value {
    let rt = runtime();
    let clock = &rt.core.clock;
    let Some(kind) = breaks::pending_kind(clock) else {
        return Value::Null;
    };
    let active_ms = if kind == BreakKind::Long {
        clock.long_active_ms
    } else {
        clock.eye_active_ms
    };
    let view = view_of(&rt);
    json!({
        "kind": kind,
        "durationSeconds": rt.core.settings.timing(kind).duration_seconds,
        "activeMinutes": (active_ms as f64 / 60_000.0).round(),
        "today": view.get("today"),
        "postponesUsed": clock.postpones_used,
        "instructions": rt.core.settings.instructions,
    })
}

/// Applies the negotiator's verdict, as long as the same break is still pending.
pub fn apply_negotiated(
    app: &AppHandle,
    kind: BreakKind,
    action: &str,
    minutes: f64,
) -> Result<(), String> {
    if action != "skip" && action != "postpone" {
        return Ok(());
    }
    let now = now_ms();
    let mut rt = runtime();
    let update = rt
        .core
        .apply_negotiated(kind, action == "skip", minutes, now)?;
    carry_out(app, &mut rt, update, now);
    Ok(())
}

/// Menu-bar actions go through the command layer as the user, like the screens.
pub fn tray_action(app: &AppHandle, id: &str) {
    let edit = match id {
        "tray:take:eye" => json!({ "type": "takeBreakNow", "kind": "eye" }),
        "tray:take:long" => json!({ "type": "takeBreakNow", "kind": "long" }),
        "tray:postpone" => json!({ "type": "postponeBreak", "minutes": 5 }),
        "tray:skip" => json!({ "type": "skipBreak" }),
        "tray:resume" => json!({ "type": "resumeBreaks" }),
        "tray:open" => return crate::windows::open_breaks(app),
        other => match other
            .strip_prefix("tray:pause:")
            .and_then(|m| m.parse::<f64>().ok())
        {
            Some(minutes) => json!({ "type": "pauseBreaks", "minutes": minutes }),
            None => return,
        },
    };
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let command = json!({ "type": "changeBreaks", "edit": edit });
        if let Err(error) =
            backend::run_command(&handle, command, blocklist_core::commands::Caller::User).await
        {
            tracing::warn!(%error, "menu-bar action failed");
        }
    });
}
