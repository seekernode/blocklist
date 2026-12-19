//! App icons as PNG, for the `fileicon://` scheme the screens use to show
//! the apps on a list. Cached: a list redraws them on every render.

use std::{collections::HashMap, sync::Mutex};

use objc2_app_kit::{NSBitmapImageFileType, NSWorkspace};
use objc2_foundation::{NSDictionary, NSSize, NSString};

static CACHE: Mutex<Option<HashMap<(String, u32), Vec<u8>>>> = Mutex::new(None);

pub fn png_for_file(path: &str, size: u32) -> Option<Vec<u8>> {
    let key = (path.to_string(), size);
    if let Some(hit) = CACHE.lock().unwrap().as_ref().and_then(|c| c.get(&key)) {
        return Some(hit.clone());
    }
    let image = NSWorkspace::sharedWorkspace().iconForFile(&NSString::from_str(path));
    let points = size.max(16) as f64;
    image.setSize(NSSize::new(points, points));
    let rep = crate::mac::symbols::draw(&image, 2.0)?.rep;
    let png = unsafe {
        rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    let bytes = png.to_vec();
    CACHE
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(key, bytes.clone());
    Some(bytes)
}

#[cfg(test)]
mod tests {
    #[test]
    fn renders_an_app_icon_as_png() {
        let png = super::png_for_file("/System/Applications/Calculator.app", 32).expect("icon");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        assert!(png.len() > 500);
    }
}
