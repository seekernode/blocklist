//! SF Symbols rendered to RGBA, for the menu-bar icon: Tauri's tray takes
//! pixels, not symbol names.

use objc2::{rc::Retained, AllocAnyThread};
use objc2_app_kit::{
    NSBitmapImageRep, NSDeviceRGBColorSpace, NSGraphicsContext, NSImage, NSImageSymbolConfiguration,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};

pub struct Drawn {
    pub rep: Retained<NSBitmapImageRep>,
    pub width: u32,
    pub height: u32,
}

/// Renders a symbol at `points` (2x for Retina). Returns RGBA bytes, width, height.
pub fn render(name: &str, points: f64) -> Option<(Vec<u8>, u32, u32)> {
    let image = NSImage::imageWithSystemSymbolName_accessibilityDescription(
        &NSString::from_str(name),
        None,
    )?;
    let config = NSImageSymbolConfiguration::configurationWithPointSize_weight(points, 0.0);
    let image = image.imageWithSymbolConfiguration(&config)?;
    let drawn = draw(&image, 2.0)?;
    let data = drawn.rep.bitmapData();
    if data.is_null() {
        return None;
    }
    let len = (drawn.width * drawn.height * 4) as usize;
    let bytes = unsafe { std::slice::from_raw_parts(data, len) }.to_vec();
    Some((bytes, drawn.width, drawn.height))
}

/// Draws an image into a fresh RGBA bitmap at `scale`.
pub fn draw(image: &NSImage, scale: f64) -> Option<Drawn> {
    let size = image.size();
    let (w, h) = (
        (size.width * scale).ceil() as isize,
        (size.height * scale).ceil() as isize,
    );
    if w <= 0 || h <= 0 {
        return None;
    }
    let rep: Retained<NSBitmapImageRep> = unsafe {
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            w,
            h,
            8,
            4,
            true,
            false,
            NSDeviceRGBColorSpace,
            w * 4,
            32,
        )?
    };
    let context = NSGraphicsContext::graphicsContextWithBitmapImageRep(&rep)?;
    NSGraphicsContext::saveGraphicsState_class();
    NSGraphicsContext::setCurrentContext(Some(&context));
    image.drawInRect(NSRect::new(
        NSPoint::new(0.0, 0.0),
        NSSize::new(w as f64, h as f64),
    ));
    context.flushGraphics();
    NSGraphicsContext::restoreGraphicsState_class();
    Some(Drawn {
        rep,
        width: w as u32,
        height: h as u32,
    })
}
