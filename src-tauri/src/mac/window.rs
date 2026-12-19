use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSWindow, NSWindowCollectionBehavior,
    NSWindowStyleMask,
};
use objc2_foundation::MainThreadMarker;
use tauri::{Manager, WebviewWindow};
use tauri_nspanel::{ManagerExt, WebviewWindowExt};

/// kCGScreenSaverWindowLevel. `floating` is not enough above a full-screen app.
const SCREEN_SAVER_LEVEL: isize = 1000;

mod panel {
    tauri_nspanel::tauri_panel! {
        panel!(BlockPanel {
            config: {
                can_become_key_window: true,
                is_floating_panel: true
            }
        })
        panel!(HeadsUpPanel {
            config: {
                can_become_key_window: false,
                is_floating_panel: true
            }
        })
    }
}
use panel::{BlockPanel, HeadsUpPanel};

/// kCGStatusWindowLevel: above normal and floating windows, below the block screen.
const STATUS_LEVEL: i64 = 25;

/// Turns a block or break window into a non-activating panel above
/// everything, on every Space including other apps' full-screen ones, and out
/// of Mission Control and the window cycle. A plain window stayed behind when
/// swiping to another app's full-screen Space; a non-activating panel is what
/// macOS shows over those. Main thread only.
pub fn make_block_window(window: &WebviewWindow) {
    // Must come before the collection behavior, or the window still won't
    // join a full-screen Space.
    set_dock_icon_hidden(true);
    let panel = match window.to_panel::<BlockPanel<tauri::Wry>>() {
        Ok(panel) => panel,
        Err(error) => {
            tracing::error!(%error, label = window.label(), "could not make a block panel");
            return;
        }
    };
    if let Err(error) = panel.add_style_mask(NSWindowStyleMask::NonactivatingPanel) {
        tracing::warn!(%error, "block panel stays activating");
    }
    panel.set_hides_on_deactivate(false);
    panel.set_level(SCREEN_SAVER_LEVEL as i64);
    panel.set_collection_behavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
}

/// Turns the heads-up into a panel that floats on every Space without ever
/// taking the keyboard, so it never interrupts typing. Unlike the block
/// screen it keeps the Dock icon, so it may not show over another app's
/// full-screen Space. Shown without activating. Main thread only.
pub fn show_heads_up_panel(window: &WebviewWindow) {
    let panel = match window.to_panel::<HeadsUpPanel<tauri::Wry>>() {
        Ok(panel) => panel,
        Err(error) => {
            tracing::error!(%error, "could not make the heads-up panel");
            let _ = window.show();
            return;
        }
    };
    if let Err(error) = panel.add_style_mask(NSWindowStyleMask::NonactivatingPanel) {
        tracing::warn!(%error, "heads-up panel stays activating");
    }
    panel.set_hides_on_deactivate(false);
    panel.set_level(STATUS_LEVEL);
    panel.set_collection_behavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    panel.show();
}

/// Shows a block panel on the current Space and gives it the keyboard, so the
/// app underneath stops getting keystrokes. Main thread only.
pub fn raise_block_window(window: &WebviewWindow) {
    match window.app_handle().get_webview_panel(window.label()) {
        Ok(panel) => panel.show_and_make_key(),
        Err(_) => {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

/// Turns a block panel back into the window Tauri made. Must run before the
/// window is destroyed: Tauri releases it as its original class, and the
/// plugin would otherwise keep a handle to a freed window. Main thread only.
pub fn release_block_window(window: &WebviewWindow) {
    if let Ok(panel) = window.app_handle().get_webview_panel(window.label()) {
        panel.to_window();
    }
}

/// Since macOS 10.14 a window only shows over another app's full-screen Space
/// when its own app has no Dock icon; level and collection behavior alone
/// aren't enough. So the app drops its Dock icon while a block or break screen
/// is up, the way Electron's `visibleOnFullScreen` does. Main thread only.
pub fn set_dock_icon_hidden(hidden: bool) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let app = NSApplication::sharedApplication(mtm);
    let policy = if hidden {
        NSApplicationActivationPolicy::Accessory
    } else {
        NSApplicationActivationPolicy::Regular
    };
    if app.activationPolicy() != policy {
        app.setActivationPolicy(policy);
    }
}

/// Makes this app the active one. A window's own focus never takes activation
/// from another app; without this the blocked app kept keyboard focus under
/// the block screen. Main thread only.
pub fn steal_focus() {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    #[allow(deprecated)]
    NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
}

pub fn set_content_protection(ns_window: *mut std::ffi::c_void, hidden: bool) {
    let Some(window) = (unsafe { (ns_window as *mut NSWindow).as_ref() }) else {
        return;
    };
    window.setSharingType(if hidden {
        objc2_app_kit::NSWindowSharingType::None
    } else {
        objc2_app_kit::NSWindowSharingType::ReadOnly
    });
}

/// The frosted full-screen look of the break screen (`fullscreen-ui`).
pub fn set_vibrancy(ns_window: *mut std::ffi::c_void) {
    set_material(
        ns_window,
        objc2_app_kit::NSVisualEffectMaterial::FullScreenUI,
    );
}

/// The translucent window background the screens' CSS is drawn over.
pub fn set_window_vibrancy(ns_window: *mut std::ffi::c_void) {
    set_material(
        ns_window,
        objc2_app_kit::NSVisualEffectMaterial::UnderWindowBackground,
    );
}

fn set_material(ns_window: *mut std::ffi::c_void, material: objc2_app_kit::NSVisualEffectMaterial) {
    use objc2::rc::Retained;
    use objc2_app_kit::{
        NSAutoresizingMaskOptions, NSVisualEffectBlendingMode, NSVisualEffectState,
        NSVisualEffectView, NSWindowOrderingMode,
    };

    let Some(window) = (unsafe { (ns_window as *mut NSWindow).as_ref() }) else {
        return;
    };
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Some(content) = window.contentView() else {
        return;
    };
    let effect: Retained<NSVisualEffectView> = NSVisualEffectView::new(mtm);
    effect.setFrame(content.bounds());
    effect.setMaterial(material);
    effect.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
    effect.setState(NSVisualEffectState::Active);
    effect.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
    );
    content.addSubview_positioned_relativeTo(&effect, NSWindowOrderingMode::Below, None);
}

/// Opts out of App Nap for the life of the process. Blocking runs on timers
/// and the hidden main window answers AI requests; App Nap would stretch the
/// one-second checks and pause that window's script.
pub fn keep_awake_for_blocking() {
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
    let token = NSProcessInfo::processInfo().beginActivityWithOptions_reason(
        NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
        &NSString::from_str("Enforcing block lists"),
    );
    std::mem::forget(token);
}
