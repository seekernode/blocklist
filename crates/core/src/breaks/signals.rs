//! Reads what the Mac is doing into a reason to hold a break back.
//!
//! The raw facts come from commands that need no permission (the app runs
//! them): `pmset -g assertions` lists which processes keep the display awake —
//! browsers and players while video plays, WebRTC during a call in a tab;
//! the frontmost app; whether a Focus is on. This is parsing and policy only.

use fancy_regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

use super::settings::BreakSettings;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DisplayAssertion {
    pub pid: i64,
    pub process: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivitySignals {
    /// The app playing video, or `None`.
    pub video: Option<String>,
    /// The app holding a call, or `None`.
    pub call: Option<String>,
    pub focus: bool,
    pub front_bundle_id: Option<String>,
    pub front_name: Option<String>,
}

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("valid pattern"))
}

static LINE: OnceLock<Regex> = OnceLock::new();
/// Keep-awake utilities hold the display on all day; they say nothing about video.
static KEEP_AWAKE: OnceLock<Regex> = OnceLock::new();
static CALL_PROCESS: OnceLock<Regex> = OnceLock::new();
static CALL_NAME: OnceLock<Regex> = OnceLock::new();

/// Apps that are a call whenever they're in front with a call window.
pub const CALL_APPS: [&str; 6] = [
    "us.zoom.xos",
    "com.microsoft.teams",
    "com.microsoft.teams2",
    "com.apple.facetime",
    "com.cisco.webexmeetingsapp",
    "com.webex.meetingmanager",
];

/// The lines under "Listed by owning process" that keep the display awake.
pub fn parse_display_assertions(text: &str) -> Vec<DisplayAssertion> {
    let line = re(&LINE, r#"^\s*pid (\d+)\((.+?)\):\s*\[[^\]]*\]\s*[\d:]+\s+(\S+)\s+named:\s*"(.*)""#);
    text.split('\n')
        .filter_map(|raw| {
            let caps = line.captures(raw).ok()??;
            let kind = caps.get(3)?.as_str();
            if kind != "PreventUserIdleDisplaySleep" && kind != "NoDisplaySleepAssertion" {
                return None;
            }
            Some(DisplayAssertion {
                pid: caps.get(1)?.as_str().parse().ok()?,
                process: caps.get(2)?.as_str().into(),
                name: caps.get(4)?.as_str().into(),
            })
        })
        .collect()
}

/// "Google Chrome Helper (Renderer)" → "Google Chrome".
fn app_name(process: &str) -> String {
    let lower = process.to_lowercase();
    let mut end = process.len();
    if let Some(idx) = lower.find(" helper") {
        end = idx;
    } else if lower.ends_with(" web content") {
        end = process.len() - " web content".len();
    }
    process[..end].trim().to_string()
}

pub fn classify_assertions(assertions: &[DisplayAssertion]) -> (Option<String>, Option<String>) {
    let keep_awake =
        re(&KEEP_AWAKE, r"(?i)^(caffeinate|amphetamine|keepingyouawake|caffeine|theine|lungo|powerd|windowserver)$");
    let call_process = re(
        &CALL_PROCESS,
        r"(?i)zoom|teams|facetime|webex|skype|whatsapp|slack|discord|gotomeeting|around|tuple",
    );
    let call_name = re(&CALL_NAME, r"(?i)webrtc|peerconnection|call|meeting|conference|capture");
    let (mut video, mut call) = (None, None);
    for a in assertions {
        if keep_awake.is_match(&a.process).unwrap_or(false) {
            continue;
        }
        let name = app_name(&a.process);
        if call_name.is_match(&a.name).unwrap_or(false) || call_process.is_match(&a.process).unwrap_or(false) {
            call.get_or_insert(name);
        } else {
            video.get_or_insert(name);
        }
    }
    (video, call)
}

/// Why a due break should wait right now, in words for the Breaks screen; `None` to go ahead.
pub fn hold_reason(settings: &BreakSettings, signals: &ActivitySignals) -> Option<String> {
    let front = signals.front_bundle_id.as_ref().map(|b| b.to_lowercase());
    if settings.defer.call {
        if let Some(call) = &signals.call {
            return Some(format!("you're in a call ({call})"));
        }
        if front.as_deref().is_some_and(|f| CALL_APPS.contains(&f)) {
            return Some(format!("you're in {}", signals.front_name.as_deref().unwrap_or("a call app")));
        }
    }
    if settings.defer.video {
        if let Some(video) = &signals.video {
            return Some(format!("{video} is playing video"));
        }
    }
    if settings.defer.focus && signals.focus {
        return Some("Focus is on".into());
    }
    if settings.defer.apps {
        if let Some(front) = front {
            if let Some(app) = settings.defer_apps.iter().find(|a| a.bundle_id.to_lowercase() == front) {
                return Some(format!("{} is in front", app.name));
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::breaks::settings::DeferApp;

    const SAMPLE: &str = r#"Listed by owning process:
   pid 1239(caffeinate): [0x00000054000f8218] 24:51:02 PreventUserIdleDisplaySleep named: "caffeinate command-line tool"
   pid 812(Google Chrome Helper (Renderer)): [0x0001] 00:03:10 PreventUserIdleDisplaySleep named: "Video Wake Lock"
   pid 900(zoom.us): [0x0002] 00:10:00 PreventUserIdleDisplaySleep named: "Zoom is in a meeting"
   pid 356(powerd): [0x0001584a0001906c] 00:20:49 PreventUserIdleSystemSleep named: "Powerd - Prevent sleep while display is on""#;

    #[test]
    fn reads_only_display_sleep_holders() {
        let procs: Vec<String> = parse_display_assertions(SAMPLE).into_iter().map(|a| a.process).collect();
        assert_eq!(procs, vec!["caffeinate", "Google Chrome Helper (Renderer)", "zoom.us"]);
    }

    #[test]
    fn tells_video_from_calls() {
        assert_eq!(
            classify_assertions(&parse_display_assertions(SAMPLE)),
            (Some("Google Chrome".into()), Some("zoom.us".into()))
        );
    }

    #[test]
    fn calls_first_and_each_switch_respected() {
        let signals = ActivitySignals { video: Some("Safari".into()), call: Some("zoom.us".into()), ..Default::default() };
        let d = BreakSettings::default();
        assert_eq!(hold_reason(&d, &signals).as_deref(), Some("you're in a call (zoom.us)"));
        let mut no_calls = d.clone();
        no_calls.defer.call = false;
        assert_eq!(hold_reason(&no_calls, &signals).as_deref(), Some("Safari is playing video"));
    }

    #[test]
    fn holds_for_chosen_app() {
        let s = BreakSettings {
            defer_apps: vec![DeferApp { bundle_id: "com.apple.Keynote".into(), name: "Keynote".into() }],
            ..BreakSettings::default()
        };
        let signals = ActivitySignals { front_bundle_id: Some("com.apple.keynote".into()), ..Default::default() };
        assert_eq!(hold_reason(&s, &signals).as_deref(), Some("Keynote is in front"));
    }
}
