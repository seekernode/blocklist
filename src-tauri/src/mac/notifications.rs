//! Asks macOS for permission to show notifications (the break warning). The
//! notification plugin's own request always answers "granted" on desktop
//! without asking, so a fresh install never got the prompt.

use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_foundation::{NSBundle, NSError};
use objc2_user_notifications::{UNAuthorizationOptions, UNUserNotificationCenter};

/// Bundled `.app` only: the notification center throws for a bare binary
/// (`just dev`), and the plugin sends those as Terminal anyway.
pub fn request_permission() {
    let path = NSBundle::mainBundle().bundlePath().to_string();
    if !path.ends_with(".app") {
        tracing::info!("not running from an app bundle; not asking for notifications");
        return;
    }
    let done = RcBlock::new(|granted: Bool, error: *mut NSError| {
        let error = unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string());
        tracing::info!(granted = granted.as_bool(), ?error, "notification permission");
    });
    UNUserNotificationCenter::currentNotificationCenter().requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
        &done,
    );
}
