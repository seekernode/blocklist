use std::{path::Path, ptr::NonNull};

use block2::RcBlock;
use objc2::{
    rc::{autoreleasepool, Retained},
    runtime::ProtocolObject,
};
use objc2_app_kit::{
    NSApplicationActivationOptions, NSRunningApplication, NSWorkspace,
    NSWorkspaceDidActivateApplicationNotification,
};
use objc2_foundation::{NSBundle, NSNotification, NSObjectProtocol, NSString};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrontApp {
    pub bundle_id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledApp {
    pub bundle_id: String,
    pub name: String,
    pub path: String,
}

// Callers include long-lived tokio threads whose implicit autorelease pool
// never drains, so every entry point here drains its own.

pub fn frontmost_app() -> Option<FrontApp> {
    autoreleasepool(|_| {
        let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        front_app_of(&app)
    })
}

fn front_app_of(app: &NSRunningApplication) -> Option<FrontApp> {
    let bundle_id = app.bundleIdentifier()?.to_string();
    if bundle_id.is_empty() {
        return None;
    }
    let name = app
        .localizedName()
        .map(|n| n.to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| bundle_id.clone());
    Some(FrontApp { bundle_id, name })
}

fn running(bundle_id: &str) -> Vec<Retained<NSRunningApplication>> {
    NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(bundle_id))
        .to_vec()
}

/// Hides every running instance of a bundle id; hiding, not quitting, so
/// nothing unsaved is lost. Returns how many it hid.
pub fn hide_app(bundle_id: &str) -> usize {
    autoreleasepool(|_| {
        running(bundle_id)
            .iter()
            .filter(|app| !app.isHidden())
            .filter(|app| app.hide())
            .count()
    })
}

/// Unhides a bundle id and brings it back to the front.
pub fn restore_app(bundle_id: &str) {
    autoreleasepool(|_| {
        for app in running(bundle_id) {
            if app.isHidden() {
                app.unhide();
            }
            #[allow(deprecated)]
            app.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows);
        }
    })
}

pub fn bundle_id_at(path: &Path) -> Option<String> {
    let bundle = NSBundle::bundleWithPath(&NSString::from_str(path.to_str()?))?;
    Some(bundle.bundleIdentifier()?.to_string())
}

fn app_directories() -> Vec<std::path::PathBuf> {
    let mut dirs = vec!["/Applications".into(), "/System/Applications".into()];
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join("Applications"));
    }
    dirs
}

/// Every installed app, one level deep for folders like Utilities, sorted by
/// name and unique by bundle id.
pub fn list_installed_apps() -> Vec<InstalledApp> {
    let mut paths = Vec::new();
    for dir in app_directories() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().is_some_and(|e| e == "app") {
                paths.push(path);
            } else if let Ok(children) = std::fs::read_dir(&path) {
                paths.extend(
                    children
                        .flatten()
                        .map(|c| c.path())
                        .filter(|p| p.extension().is_some_and(|e| e == "app")),
                );
            }
        }
    }

    let mut seen = std::collections::HashSet::new();
    let mut apps: Vec<InstalledApp> = paths
        .into_iter()
        .filter_map(|path| {
            let bundle_id = bundle_id_at(&path)?;
            let name = path.file_stem()?.to_string_lossy().into_owned();
            Some(InstalledApp {
                bundle_id,
                name,
                path: path.to_string_lossy().into_owned(),
            })
        })
        .filter(|app| seen.insert(app.bundle_id.clone()))
        .collect();
    apps.sort_by_key(|app| app.name.to_lowercase());
    apps
}

/// Calls `on_activate` whenever another app becomes active. Must be called on
/// the main thread; the observer lives for the life of the process.
pub fn observe_activations(on_activate: impl Fn(FrontApp) + 'static) {
    let block = RcBlock::new(move |note: NonNull<NSNotification>| {
        let note = unsafe { note.as_ref() };
        let Some(object) = note.object() else { return };
        let Ok(app) = object.downcast::<NSRunningApplication>() else {
            return;
        };
        if let Some(front) = front_app_of(&app) {
            on_activate(front);
        }
    });
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    let token: Retained<ProtocolObject<dyn NSObjectProtocol>> = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceDidActivateApplicationNotification),
            None,
            None,
            &block,
        )
    };
    std::mem::forget(token);
}

pub fn is_running(bundle_id: &str) -> bool {
    autoreleasepool(|_| !running(bundle_id).is_empty())
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_bundle_ids_and_lists_apps() {
        let id = super::bundle_id_at(std::path::Path::new("/System/Applications/Calculator.app"));
        assert_eq!(id.as_deref(), Some("com.apple.calculator"));
        let apps = super::list_installed_apps();
        assert!(apps.iter().any(|a| a.bundle_id == "com.apple.calculator"));
        let mut ids: Vec<_> = apps.iter().map(|a| &a.bundle_id).collect();
        ids.dedup();
        assert_eq!(ids.len(), apps.len());
    }
}
