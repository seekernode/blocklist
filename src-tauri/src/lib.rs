mod agent_route;
mod ai_bridge;
mod ai_host;
mod backend;
mod block_page;
mod break_watchdog;
mod breaks;
mod browser;
mod browser_watch;
mod heads_up;
mod ipc;
mod logging;
mod mac;
mod server;
mod store;
mod system_proxy;
mod tray;
mod watcher;
mod windows;

use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu},
    Manager, RunEvent,
};

fn app_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
    let app_menu = Submenu::with_items(
        app,
        "Block List",
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(AboutMetadata::default()))?,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit, &window])
}

pub fn run() {
    let context = tauri::generate_context!();
    let _log_guard = logging::init(&context.config().identifier);
    tracing::info!(version = env!("CARGO_PKG_VERSION"), "Block List starting");

    let app = tauri::Builder::default()
        // A second copy would fight the first over the port and the block screen.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            windows::show_main(app)
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_nspanel::init())
        .invoke_handler(tauri::generate_handler![ipc::ipc])
        .register_asynchronous_uri_scheme_protocol("fileicon", |_ctx, request, responder| {
            let query = request.uri().query().unwrap_or_default().to_string();
            std::thread::spawn(move || {
                let params: std::collections::HashMap<String, String> =
                    url::form_urlencoded::parse(query.as_bytes())
                        .into_owned()
                        .collect();
                let size = params
                    .get("size")
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(32);
                let png = params
                    .get("path")
                    .and_then(|path| mac::icons::png_for_file(path, size));
                let response = match png {
                    Some(bytes) => tauri::http::Response::builder()
                        .header("Content-Type", "image/png")
                        .header("Cache-Control", "max-age=3600")
                        .body(bytes),
                    None => tauri::http::Response::builder()
                        .status(404)
                        .body(Vec::new()),
                };
                responder.respond(response.expect("static response parts are valid"));
            });
        })
        .menu(app_menu)
        // The main window hides instead of closing: its webview hosts the AI
        // parts the block screen asks for.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .on_menu_event(|app, event| {
            if event.id() == "settings" {
                windows::open_settings(app, None);
            }
        })
        .setup(|app| {
            mac::window::keep_awake_for_blocking();
            let dir = app.path().app_data_dir()?;
            let store = store::Store::new(dir);
            tracing::info!(dir = %store.dir().display(), "data directory");
            breaks::init(store.clone());
            app.manage(backend::Backend::load(store));

            if let Some(main) = app.get_webview_window("main") {
                if let Ok(ns_window) = main.ns_window() {
                    mac::window::set_window_vibrancy(ns_window);
                }
            }
            let handle = app.handle().clone();
            let data_dir = app.path().app_data_dir()?;
            tauri::async_runtime::block_on(server::start(handle.clone(), data_dir));
            backend::reconcile_system_proxy(&handle);
            watcher::start(&handle);
            break_watchdog::start(&handle);
            breaks::start(&handle);
            heads_up::start(&handle);
            mac::notifications::request_permission();
            if backend::is_enabled(&handle) {
                browser_watch::start(&handle);
            }
            Ok(())
        })
        .build(context)
        .expect("error while building Block List");

    app.run(|handle, event| match event {
        // Closing the last window keeps the app running: blocking must not stop.
        RunEvent::ExitRequested {
            api, code: None, ..
        } => api.prevent_exit(),
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => windows::show_main(handle),
        _ => {}
    });
}
