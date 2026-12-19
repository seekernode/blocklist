//! The block screen: one self-contained HTML document, served by the local
//! server to blocked sites and loaded by the block window for blocked apps.

use serde::Deserialize;
use serde_json::json;

const STYLES: &str = include_str!("../assets/block-page.css");
const SCRIPT: &str = include_str!("../assets/block-page.js");

/// What the page shows before anyone types.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageContext {
    pub kind: String,
    pub label: String,
    pub list_name: String,
    pub rule_label: String,
    pub mode: String,
    pub breathe_seconds: i64,
    pub min_reason_length: i64,
    pub passes_left: Option<i64>,
    pub minutes_left: Option<f64>,
    pub unavailable_reason: Option<String>,
    pub target_value: String,
}

pub struct PageText<'a> {
    pub title: &'a str,
    pub message: &'a str,
}

/// Numbers as JavaScript prints them: 12, 12.5.
fn js_number(value: f64) -> String {
    if value.fract() == 0.0 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn render(context: &PageContext, text: &PageText, app_name: &str, token: &str) -> String {
    let title = escape(text.title);
    let message = escape(text.message);
    let site = escape(&context.label);
    let name = escape(app_name);
    let can_ask = context.mode != "block" && context.unavailable_reason.is_none();

    let cause = if context.list_name.is_empty() {
        String::new()
    } else {
        let rule = if context.rule_label.is_empty() {
            String::new()
        } else {
            format!(" · rule: {}", escape(&context.rule_label))
        };
        format!(
            "<p class=\"cause\">Blocked by “{}”{rule}</p>",
            escape(&context.list_name)
        )
    };

    let config = json!({
        "target": { "kind": context.kind, "value": context.target_value, "name": context.label },
        "mode": context.mode,
        "breatheSeconds": context.breathe_seconds,
        "minReasonLength": context.min_reason_length,
        "unavailableReason": context.unavailable_reason,
        "token": token,
    })
    .to_string()
    .replace('<', "\\u003c");

    let mut allowance_parts = Vec::new();
    if let Some(passes) = context.passes_left {
        allowance_parts.push(format!(
            "{passes} pass{}",
            if passes == 1 { "" } else { "es" }
        ));
    }
    if let Some(minutes) = context.minutes_left {
        allowance_parts.push(format!("{} minutes", js_number(minutes)));
    }
    let allowance = if allowance_parts.is_empty() {
        String::new()
    } else {
        format!(
            "<p class=\"hint\" style=\"margin-top:16px\">{} left today.</p>",
            allowance_parts.join(" and ")
        )
    };

    let min = context.min_reason_length;
    let hint = match context.mode.as_str() {
        "negotiate" => format!("At least {min} characters, then the negotiator decides."),
        "aiCheck" => format!("At least {min} characters, then a quick AI check decides."),
        _ => format!("At least {min} characters earns a short pass."),
    };
    let continue_label = if context.kind == "app" {
        format!("Open {site}")
    } else {
        format!("Continue to {site}")
    };

    let panel = if can_ask {
        format!(
            r#"<div class="panel">
      <div id="form">
        <p class="hint" id="breathe"></p>
        <textarea id="reason" placeholder="What do you need it for, specifically?"></textarea>
        <div class="row">
          <span class="hint" id="hint" style="margin:0">{hint}</span>
          <button id="submit" disabled>Request access</button>
        </div>
      </div>
      <p class="hint hidden" id="thinking">Thinking…</p>
      <p class="verdict hidden" id="verdict"></p>
      <div class="row end hidden" id="retry">
        <button class="secondary" id="retry-button">Try a different reason</button>
      </div>
      <div class="row end hidden" id="continue">
        <button id="continue-button">{continue_label}</button>
      </div>
      <p class="verdict deny hidden" id="continue-error"></p>
      {allowance}
    </div>"#
        )
    } else if let Some(reason) = &context.unavailable_reason {
        format!(
            "<div class=\"panel\"><p class=\"verdict deny\">{}</p></div>",
            escape(reason)
        )
    } else {
        String::new()
    };

    let dismiss = if context.kind == "app" {
        r#"<div class="row end"><button class="secondary" id="dismiss">Close</button></div>"#
    } else {
        ""
    };
    let message_html = if message.is_empty() {
        String::new()
    } else {
        format!("<p class=\"message\">{message}</p>")
    };

    format!(
        r#"<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{title}</title>
    <style>{STYLES}</style>
  </head>
  <body>
    <main>
      <span class="badge">Blocked</span>
      <h1>{title}</h1>
      {message_html}
      <div class="host">{site}</div>
      {cause}
      {panel}
      {dismiss}
      <footer>Blocked by {name}</footer>
    </main>
    <script>const CONFIG = {config};{SCRIPT}</script>
  </body>
</html>
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context(mode: &str, unavailable: Option<&str>) -> PageContext {
        PageContext {
            kind: "app".into(),
            label: "Calculator <x>".into(),
            list_name: "Focus".into(),
            rule_label: "Calculator".into(),
            mode: mode.into(),
            breathe_seconds: 5,
            min_reason_length: 20,
            passes_left: Some(1),
            minutes_left: Some(12.5),
            unavailable_reason: unavailable.map(Into::into),
            target_value: "com.apple.calculator".into(),
        }
    }

    const TEXT: PageText = PageText {
        title: "Not now",
        message: "",
    };

    #[test]
    fn block_mode_has_no_request_form_but_apps_can_close() {
        let html = render(&context("block", None), &TEXT, "Block List", "t");
        assert!(!html.contains("id=\"reason\""));
        assert!(html.contains("id=\"dismiss\""));
        assert!(html.contains("Calculator &lt;x&gt;"));
    }

    #[test]
    fn reason_mode_shows_form_and_singular_pass() {
        let html = render(&context("reason", None), &TEXT, "Block List", "t");
        assert!(html.contains("id=\"reason\""));
        assert!(html.contains("1 pass and 12.5 minutes left today."));
        assert!(html.contains("earns a short pass"));
    }

    #[test]
    fn unavailable_reason_replaces_the_form() {
        let html = render(
            &context("reason", Some("Out of passes")),
            &TEXT,
            "Block List",
            "t",
        );
        assert!(!html.contains("id=\"reason\""));
        assert!(html.contains("Out of passes"));
    }

    #[test]
    fn config_cannot_close_the_script_tag() {
        let mut ctx = context("reason", None);
        ctx.label = "</script><script>alert(1)".into();
        let html = render(&ctx, &TEXT, "Block List", "t");
        assert!(!html.contains("</script><script>alert(1)"));
    }
}
