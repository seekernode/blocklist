//! What the Mac is doing, for the break clock. Idle time, the front app and
//! Focus are native calls. Display assertions still come from
//! `pmset`, whose output the core already knows how to read.

use std::{ptr::NonNull, time::Duration};

use block2::RcBlock;
use objc2_foundation::{NSDistributedNotificationCenter, NSNotification, NSString};
use system_configuration::core_foundation::{
    base::TCFType,
    propertylist::CFPropertyList,
    string::{CFString, CFStringRef},
};

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFPreferencesCopyAppValue(key: CFStringRef, app: CFStringRef) -> *const std::ffi::c_void;
}

const COMBINED_SESSION_STATE: i32 = 0;
const ANY_INPUT_EVENT: u32 = u32::MAX;

/// Seconds since the last keyboard or mouse input.
pub fn idle_seconds() -> f64 {
    unsafe { CGEventSourceSecondsSinceLastEventType(COMBINED_SESSION_STATE, ANY_INPUT_EVENT) }
}

/// The Focus menu-bar item only exists while a Focus is on (the key gained
/// "CC" in macOS 26).
pub fn focus_on() -> bool {
    let app = CFString::from_static_string("com.apple.controlcenter");
    [
        "NSStatusItem VisibleCC FocusModes",
        "NSStatusItem Visible FocusModes",
    ]
    .iter()
    .any(|key| {
        let key = CFString::new(key);
        let raw = unsafe {
            CFPreferencesCopyAppValue(key.as_concrete_TypeRef(), app.as_concrete_TypeRef())
        };
        if raw.is_null() {
            return false;
        }
        let value = unsafe { CFPropertyList::wrap_under_create_rule(raw as _) };
        value
            .downcast::<system_configuration::core_foundation::number::CFNumber>()
            .and_then(|n| n.to_i64())
            .or_else(|| {
                value
                    .downcast::<system_configuration::core_foundation::boolean::CFBoolean>()
                    .map(|b| bool::from(b) as i64)
            })
            == Some(1)
    })
}

/// `pmset -g assertions`, or empty when it hangs or fails, which reads as
/// "nothing to report" and lets the break go ahead.
pub async fn pmset_assertions() -> String {
    let run = tokio::process::Command::new("/usr/bin/pmset")
        .args(["-g", "assertions"])
        .kill_on_drop(true)
        .output();
    match tokio::time::timeout(Duration::from_secs(3), run).await {
        Ok(Ok(output)) => String::from_utf8_lossy(&output.stdout).into_owned(),
        _ => String::new(),
    }
}

/// Lock and unlock arrive as distributed notifications, so the clock knows at
/// once. Main thread only; observers live for the process.
pub fn watch_lock_state(on_change: impl Fn(bool) + Clone + 'static) {
    let center = NSDistributedNotificationCenter::defaultCenter();
    for (name, locked) in [
        ("com.apple.screenIsLocked", true),
        ("com.apple.screenIsUnlocked", false),
    ] {
        let callback = on_change.clone();
        let block = RcBlock::new(move |_: NonNull<NSNotification>| callback(locked));
        let token = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(&NSString::from_str(name)),
                None,
                None,
                &block,
            )
        };
        std::mem::forget(token);
    }
}
