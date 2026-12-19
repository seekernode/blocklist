//! The menu-bar item for breaks: a countdown title and quick actions. Built from the breaks view JSON the screens get.

use std::sync::Mutex;

use serde_json::Value;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{TrayIcon, TrayIconBuilder},
    AppHandle,
};

const PAUSE_PRESETS: [u32; 3] = [30, 60, 120];

#[derive(Default)]
struct Shown {
    glyph: String,
    title: String,
    menu: String,
}

static TRAY: Mutex<Option<TrayIcon>> = Mutex::new(None);
static SHOWN: Mutex<Option<Shown>> = Mutex::new(None);

fn minutes_until(at_ms: i64, now_ms: i64) -> i64 {
    ((at_ms - now_ms) as f64 / 60_000.0).ceil().max(0.0) as i64
}

fn kind_words(kind: &str) -> &'static str {
    if kind == "long" {
        "long break"
    } else {
        "eye break"
    }
}

fn capitalized(text: &str) -> String {
    let mut chars = text.chars();
    chars
        .next()
        .map(|c| c.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

fn paused_until(view: &Value) -> Option<i64> {
    view.get("pausedUntilMs").and_then(Value::as_i64)
}

fn phase(view: &Value) -> (&str, &str) {
    let phase = view.get("phase").unwrap_or(&Value::Null);
    (
        phase
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("working"),
        phase.get("kind").and_then(Value::as_str).unwrap_or("eye"),
    )
}

pub fn glyph_for(view: &Value) -> &'static str {
    if paused_until(view).is_some() {
        return "pause.circle";
    }
    if phase(view).0 == "onBreak" {
        "eye.fill"
    } else {
        "eye"
    }
}

pub fn title_for(view: &Value, now_ms: i64) -> String {
    if paused_until(view).is_some() {
        return String::new();
    }
    match phase(view).0 {
        "onBreak" => "Break".into(),
        "warning" => "Now".into(),
        "deferred" => "Waiting".into(),
        _ => view
            .get("next")
            .and_then(|n| n.get("atMs"))
            .and_then(Value::as_i64)
            .map(|at| format!("{}m", minutes_until(at, now_ms)))
            .unwrap_or_default(),
    }
}

pub fn status_line(view: &Value, now_ms: i64) -> String {
    if let Some(until) = paused_until(view) {
        return format!("Paused for {} min", minutes_until(until, now_ms));
    }
    let (kind_type, kind) = phase(view);
    match kind_type {
        "onBreak" => format!("On a {}", kind_words(kind)),
        "warning" => format!("{} starting", capitalized(kind_words(kind))),
        "deferred" => format!(
            "Waiting: {}",
            view.pointer("/phase/reason")
                .and_then(Value::as_str)
                .unwrap_or_default()
        ),
        _ => match view.get("next") {
            Some(next) if !next.is_null() => format!(
                "Next {} in {} min",
                kind_words(next.get("kind").and_then(Value::as_str).unwrap_or("eye")),
                minutes_until(
                    next.get("atMs").and_then(Value::as_i64).unwrap_or(now_ms),
                    now_ms
                )
            ),
            _ => "No breaks scheduled".into(),
        },
    }
}

fn build_menu(
    app: &AppHandle,
    view: &Value,
    now_ms: i64,
) -> tauri::Result<(Menu<tauri::Wry>, String)> {
    let pending = phase(view).0 != "working";
    let postpones_left = view.get("postponesLeft").and_then(Value::as_i64);
    let can_postpone = pending && postpones_left.is_none_or(|left| left > 0);
    let can_skip = pending
        && view
            .get("canSkip")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    let status = status_line(view, now_ms);

    let menu = Menu::new(app)?;
    let mut signature = vec![status.clone()];
    menu.append(&MenuItem::with_id(
        app,
        "tray:status",
        &status,
        false,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "tray:take:eye",
        "Take Eye Break Now",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "tray:take:long",
        "Take Long Break Now",
        true,
        None::<&str>,
    )?)?;
    if can_postpone || can_skip {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        if can_postpone {
            menu.append(&MenuItem::with_id(
                app,
                "tray:postpone",
                "Postpone 5 Minutes",
                true,
                None::<&str>,
            )?)?;
            signature.push("postpone".into());
        }
        if can_skip {
            menu.append(&MenuItem::with_id(
                app,
                "tray:skip",
                "Skip This Break",
                true,
                None::<&str>,
            )?)?;
            signature.push("skip".into());
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    if paused_until(view).is_some() {
        menu.append(&MenuItem::with_id(
            app,
            "tray:resume",
            "Resume Breaks",
            true,
            None::<&str>,
        )?)?;
        signature.push("resume".into());
    } else {
        let items: Vec<MenuItem<tauri::Wry>> = PAUSE_PRESETS
            .iter()
            .map(|m| {
                let label = if *m < 60 {
                    format!("For {m} Minutes")
                } else {
                    format!("For {} Hour{}", m / 60, if *m > 60 { "s" } else { "" })
                };
                MenuItem::with_id(app, format!("tray:pause:{m}"), label, true, None::<&str>)
            })
            .collect::<tauri::Result<_>>()?;
        let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
            items.iter().map(|i| i as _).collect();
        menu.append(&Submenu::with_items(app, "Pause Breaks", true, &refs)?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "tray:open",
        "Open Breaks…",
        true,
        None::<&str>,
    )?)?;
    Ok((menu, signature.join("|")))
}

fn icon(glyph: &str) -> Option<Image<'static>> {
    crate::mac::symbols::render(glyph, 15.0).map(|(rgba, w, h)| Image::new_owned(rgba, w, h))
}

/// Updates the menu-bar item from a breaks view; removes it when breaks are off.
/// Main thread only.
pub fn update(app: &AppHandle, view: &Value, now_ms: i64) {
    let enabled = view
        .pointer("/settings/enabled")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut tray = TRAY.lock().unwrap();
    let mut shown = SHOWN.lock().unwrap();
    if !enabled {
        if let Some(existing) = tray.take() {
            let _ = app.remove_tray_by_id(existing.id());
        }
        *shown = None;
        return;
    }

    let glyph = glyph_for(view);
    if tray.is_none() {
        let mut builder = TrayIconBuilder::with_id("breaks")
            .tooltip("Block List breaks")
            .icon_as_template(true);
        if let Some(image) = icon(glyph) {
            builder = builder.icon(image);
        }
        match builder
            .on_menu_event(|app, event| crate::breaks::tray_action(app, event.id().as_ref()))
            .build(app)
        {
            Ok(created) => *tray = Some(created),
            Err(error) => {
                tracing::error!(%error, "could not create the menu-bar item");
                return;
            }
        }
        *shown = Some(Shown {
            glyph: glyph.into(),
            ..Default::default()
        });
    }
    let (Some(tray), Some(shown)) = (tray.as_ref(), shown.as_mut()) else {
        return;
    };

    if shown.glyph != glyph {
        let _ = tray.set_icon(icon(glyph));
        let _ = tray.set_icon_as_template(true);
        shown.glyph = glyph.into();
    }
    let title = title_for(view, now_ms);
    if shown.title != title {
        let _ = tray.set_title(Some(&title));
        shown.title = title;
    }
    match build_menu(app, view, now_ms) {
        Ok((menu, signature)) if signature != shown.menu => {
            let _ = tray.set_menu(Some(menu));
            shown.menu = signature;
        }
        Ok(_) => {}
        Err(error) => tracing::warn!(%error, "could not build the menu-bar menu"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn titles_follow_the_phase() {
        let now = 1_000_000;
        assert_eq!(
            title_for(
                &json!({ "phase": { "type": "onBreak", "kind": "eye" } }),
                now
            ),
            "Break"
        );
        assert_eq!(
            title_for(
                &json!({ "phase": { "type": "working" }, "next": { "atMs": now + 90_000, "kind": "eye" } }),
                now
            ),
            "2m"
        );
        assert_eq!(
            title_for(
                &json!({ "pausedUntilMs": now + 1, "phase": { "type": "working" } }),
                now
            ),
            ""
        );
    }

    #[test]
    fn status_line_names_the_kind() {
        let view = json!({ "phase": { "type": "warning", "kind": "long" } });
        assert_eq!(status_line(&view, 0), "Long break starting");
        assert_eq!(glyph_for(&view), "eye");
    }
}
