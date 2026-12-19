//! The app's windows: main, settings, the full-screen block screen and the
//! break screen.

use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex,
};

use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

const BLOCK: &str = "block";
const SETTINGS: &str = "settings";
const MAIN: &str = "main";
const HEADS_UP: &str = "heads-up";
/// Logical size and gap from the screen corner, like Granola's reminder.
const HEADS_UP_SIZE: (f64, f64) = (360.0, 92.0);
const HEADS_UP_MARGIN: f64 = 12.0;

/// The URL the block window shows, so an unchanged target doesn't reload a
/// page that is still loading (which aborts it).
static BLOCK_URL: Mutex<Option<String>> = Mutex::new(None);

pub fn show_main(app: &AppHandle) {
    let window = match app.get_webview_window(MAIN) {
        Some(window) => window,
        None => match WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
            .title("Block List")
            .inner_size(800.0, 650.0)
            .min_inner_size(390.0, 456.0)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .transparent(true)
            .build()
        {
            Ok(window) => {
                if let Ok(ns_window) = window.ns_window() {
                    crate::mac::window::set_window_vibrancy(ns_window);
                }
                window
            }
            Err(error) => {
                tracing::error!(%error, "could not open the main window");
                return;
            }
        },
    };
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// A small reminder in the top-right corner of the display under the cursor,
/// replacing any already up. `payload` is handed to the page as
/// `window.__HEADS_UP__`. Main thread only.
pub fn open_heads_up(app: &AppHandle, payload: &serde_json::Value) {
    close_heads_up(app);
    let script = format!("window.__HEADS_UP__ = {payload};");
    let built = WebviewWindowBuilder::new(app, HEADS_UP, WebviewUrl::App("heads-up.html".into()))
        .title("Heads-up")
        .initialization_script(&script)
        .inner_size(HEADS_UP_SIZE.0, HEADS_UP_SIZE.1)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build();
    let window = match built {
        Ok(window) => window,
        Err(error) => {
            tracing::error!(%error, "could not open the heads-up");
            return;
        }
    };
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let x = area.position.x + area.size.width as i32 - ((HEADS_UP_SIZE.0 + HEADS_UP_MARGIN) * scale) as i32;
        let y = area.position.y + (HEADS_UP_MARGIN * scale) as i32;
        let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
    }
    crate::mac::window::show_heads_up_panel(&window);
}

/// Safe from any thread; the AppKit part runs on the main thread.
pub fn close_heads_up(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(HEADS_UP) {
        let _ = app.run_on_main_thread(move || {
            crate::mac::window::release_block_window(&window);
            let _ = window.destroy();
        });
    }
}

/// The menu bar's "Open Breaks…": the main window on the Breaks screen.
pub fn open_breaks(app: &AppHandle) {
    show_main(app);
    crate::mac::window::steal_focus();
    let _ = app.emit("app:navigate", serde_json::json!({ "to": "/breaks" }));
}

pub fn open_settings(app: &AppHandle, section: Option<String>) {
    if let Some(window) = app.get_webview_window(SETTINGS) {
        let _ = window.show();
        let _ = window.set_focus();
        if let Some(section) = section {
            let _ = app.emit("settings:show-section", section);
        }
        return;
    }
    let path = match &section {
        Some(section) => format!(
            "settings.html#{}",
            url::form_urlencoded::byte_serialize(section.as_bytes()).collect::<String>()
        ),
        None => "settings.html".into(),
    };
    match WebviewWindowBuilder::new(app, SETTINGS, WebviewUrl::App(path.into()))
        .title("Settings")
        .inner_size(760.0, 620.0)
        .min_inner_size(640.0, 480.0)
        .center()
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .transparent(true)
        .build()
    {
        Ok(window) => {
            if let Ok(ns_window) = window.ns_window() {
                crate::mac::window::set_window_vibrancy(ns_window);
            }
        }
        Err(error) => tracing::error!(%error, "could not open settings"),
    }
}

pub fn close_settings(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(SETTINGS) {
        let _ = window.close();
    }
}

pub fn is_block_window_open(app: &AppHandle) -> bool {
    app.get_webview_window(BLOCK).is_some()
}

pub fn close_block_window(app: &AppHandle) {
    *BLOCK_URL.lock().unwrap() = None;
    if let Some(window) = app.get_webview_window(BLOCK) {
        let _ = app.run_on_main_thread(move || destroy_block_window(&window));
        tracing::info!("block screen closed");
    }
    if break_windows(app).is_empty() {
        restore_dock_icon(app);
    }
}

/// Main thread only.
fn destroy_block_window(window: &WebviewWindow) {
    crate::mac::window::release_block_window(window);
    let _ = window.destroy();
}

/// Gives the Dock icon back once the last block or break screen is gone.
fn restore_dock_icon(app: &AppHandle) {
    let _ = app.run_on_main_thread(|| crate::mac::window::set_dock_icon_hidden(false));
}

/// The display under the cursor, which is where a full-screen app is.
fn fit_to_active_display(app: &AppHandle, window: &WebviewWindow) {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let _ = window.set_position(Position::Physical(PhysicalPosition::new(
            monitor.position().x,
            monitor.position().y,
        )));
        let _ = window.set_size(Size::Physical(PhysicalSize::new(
            monitor.size().width,
            monitor.size().height,
        )));
    }
}

/// Brings the block window forward and makes this the active app.
fn take_over(app: &AppHandle, window: &WebviewWindow) {
    fit_to_active_display(app, window);
    crate::mac::window::steal_focus();
    crate::mac::window::raise_block_window(window);
}

/// Shows the block screen for `url`, or re-raises it when already open
/// (typically after a swipe back into a full-screen Space). Main thread only.
pub fn open_block_window(app: &AppHandle, url: &str) {
    if let Some(window) = app.get_webview_window(BLOCK) {
        let mut current = BLOCK_URL.lock().unwrap();
        if current.as_deref() != Some(url) {
            *current = Some(url.to_string());
            if let Ok(parsed) = url.parse() {
                let _ = window.navigate(parsed);
            }
        }
        drop(current);
        take_over(app, &window);
        return;
    }

    let Ok(parsed) = url.parse() else {
        tracing::warn!(url, "block page URL did not parse");
        return;
    };
    let built = WebviewWindowBuilder::new(app, BLOCK, WebviewUrl::External(parsed))
        .title("Blocked")
        .decorations(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .closable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .visible(false)
        .build();
    let window = match built {
        Ok(window) => window,
        Err(error) => {
            tracing::error!(%error, "could not open the block screen");
            return;
        }
    };
    *BLOCK_URL.lock().unwrap() = Some(url.to_string());
    crate::mac::window::make_block_window(&window);
    take_over(app, &window);
    tracing::info!(url, "block screen shown");
}

const BREAK_PREFIX: &str = "break-";
static BREAK_HIDDEN: AtomicBool = AtomicBool::new(true);
/// Whether the break clock wants a break screen. Flipped off the main thread
/// the moment a break starts or ends, so main-thread work queued before the
/// open or close (activation re-raises, backstop ticks) sees the change.
static BREAK_WANTED: AtomicBool = AtomicBool::new(false);
/// The live break screen's session. Labels carry it (`break-<session>-<n>`):
/// `destroy` only queues the close, so a closed screen's windows stay listed
/// for a while and must not count as open or be raised again.
static BREAK_SESSION: AtomicU64 = AtomicU64::new(0);
static NEXT_BREAK_SESSION: AtomicU64 = AtomicU64::new(1);

fn windows_with_prefix(app: &AppHandle, prefix: &str) -> Vec<WebviewWindow> {
    app.webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with(prefix))
        .map(|(_, window)| window)
        .collect()
}

/// The live break screen's windows.
fn break_windows(app: &AppHandle) -> Vec<WebviewWindow> {
    match BREAK_SESSION.load(Ordering::SeqCst) {
        0 => Vec::new(),
        session => windows_with_prefix(app, &format!("{BREAK_PREFIX}{session}-")),
    }
}

/// Whether a break screen is up and its break still running.
pub fn is_break_open(app: &AppHandle) -> bool {
    BREAK_WANTED.load(Ordering::SeqCst) && !break_windows(app).is_empty()
}

/// Called by the break clock when a break starts or ends, before it queues
/// the open or close. Safe from any thread.
pub fn set_break_wanted(wanted: bool) {
    BREAK_WANTED.store(wanted, Ordering::SeqCst);
}

/// Hides break screens from screen sharing and recordings when set. Safe from
/// any thread; the AppKit part runs on the main thread.
pub fn set_break_windows_hidden(app: &AppHandle, hidden: bool) {
    BREAK_HIDDEN.store(hidden, Ordering::SeqCst);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        for window in break_windows(&handle) {
            if let Ok(ns_window) = window.ns_window() {
                crate::mac::window::set_content_protection(ns_window, hidden);
            }
        }
    });
}

/// One break screen per display, above everything; re-raises it when already
/// up. Does nothing once the break is over. Main thread only.
pub fn open_break_windows(app: &AppHandle) {
    if !BREAK_WANTED.load(Ordering::SeqCst) {
        return;
    }
    let open = break_windows(app);
    if !open.is_empty() {
        let _step = crate::break_watchdog::step("re-raising the break screen");
        crate::mac::window::steal_focus();
        for window in open.iter().rev() {
            crate::mac::window::raise_block_window(window);
        }
        return;
    }
    let mut monitors = app.available_monitors().unwrap_or_default();
    // With the displays asleep AppKit can report none; one window still has to
    // exist so the break is on screen the moment they wake.
    if monitors.is_empty() {
        monitors.extend(app.primary_monitor().ok().flatten());
    }
    let session = NEXT_BREAK_SESSION.fetch_add(1, Ordering::SeqCst);
    BREAK_SESSION.store(session, Ordering::SeqCst);
    crate::break_watchdog::opening();
    tracing::info!(
        displays = monitors.len(),
        session,
        "showing the break screen"
    );
    let hidden = BREAK_HIDDEN.load(Ordering::SeqCst);
    let targets: Vec<Option<&tauri::Monitor>> = if monitors.is_empty() {
        vec![None]
    } else {
        monitors.iter().map(Some).collect()
    };
    for (index, monitor) in targets.into_iter().enumerate() {
        let label = format!("{BREAK_PREFIX}{session}-{index}");
        let building = crate::break_watchdog::step("building a break window");
        let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("break.html".into()))
            .title("Break")
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .transparent(true)
            .resizable(false)
            .minimizable(false)
            .maximizable(false)
            .closable(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .visible(false)
            .build();
        let window = match built {
            Ok(window) => window,
            Err(error) => {
                tracing::error!(%error, "could not open a break screen");
                continue;
            }
        };
        crate::break_watchdog::window_opened(&label);
        if let Some(monitor) = monitor {
            let _ = window.set_position(Position::Physical(PhysicalPosition::new(
                monitor.position().x,
                monitor.position().y,
            )));
            let _ = window.set_size(Size::Physical(PhysicalSize::new(
                monitor.size().width,
                monitor.size().height,
            )));
        } else {
            let _ = window.maximize();
        }
        drop(building);
        let _step = crate::break_watchdog::step("making a break panel");
        crate::mac::window::make_block_window(&window);
        if let Ok(ns_window) = window.ns_window() {
            crate::mac::window::set_content_protection(ns_window, hidden);
            crate::mac::window::set_vibrancy(ns_window);
        }
    }
    let _step = crate::break_watchdog::step("raising the break screen");
    crate::mac::window::steal_focus();
    for window in break_windows(app).iter().rev() {
        crate::mac::window::raise_block_window(window);
    }
}

/// Takes down every break window, the live screen's and any left over.
/// Main thread only.
pub fn close_break_windows(app: &AppHandle) {
    let _step = crate::break_watchdog::step("closing the break screen");
    BREAK_SESSION.store(0, Ordering::SeqCst);
    crate::break_watchdog::closed();
    let windows = windows_with_prefix(app, BREAK_PREFIX);
    let count = windows.len();
    for window in windows {
        // `destroy` waits its turn behind other main-thread work; hiding doesn't.
        let _ = window.hide();
        destroy_block_window(&window);
    }
    if count > 0 {
        tracing::info!(windows = count, "break screen closed");
    }
    if app.get_webview_window(BLOCK).is_none() {
        restore_dock_icon(app);
    }
}
