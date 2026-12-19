//! What the user set up for breaks. Two kinds: a short eye break and a long
//! break, each with its own rhythm in active minutes.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::json::{bool_of, clamp_round, num_of, record, slice_chars, str_of};
use crate::model::sanitize_schedule;
use crate::schedule::Schedule;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BreakKind {
    Eye,
    Long,
}

impl BreakKind {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "eye" => Some(BreakKind::Eye),
            "long" => Some(BreakKind::Long),
            _ => None,
        }
    }

    pub fn words(self) -> &'static str {
        match self {
            BreakKind::Eye => "eye break",
            BreakKind::Long => "long break",
        }
    }
}

/// How hard it is to get out of a break:
/// - gentle: postpone or skip any time.
/// - balanced: postpone twice per break, no skipping.
/// - strict: postpone once, no skipping.
/// - negotiate: say why, and the AI negotiator decides (postpone, skip, or no).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SkipMode {
    Gentle,
    Balanced,
    Strict,
    Negotiate,
}

impl SkipMode {
    pub const ALL: [SkipMode; 4] = [SkipMode::Gentle, SkipMode::Balanced, SkipMode::Strict, SkipMode::Negotiate];

    pub fn as_str(self) -> &'static str {
        match self {
            SkipMode::Gentle => "gentle",
            SkipMode::Balanced => "balanced",
            SkipMode::Strict => "strict",
            SkipMode::Negotiate => "negotiate",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|m| m.as_str() == value)
    }

    /// Postpones allowed per break; `None` is unlimited. Negotiate goes through the negotiator.
    pub fn postpone_limit(self) -> Option<u32> {
        match self {
            SkipMode::Gentle => None,
            SkipMode::Balanced => Some(2),
            SkipMode::Strict => Some(1),
            SkipMode::Negotiate => Some(0),
        }
    }

    pub fn can_skip(self) -> bool {
        self == SkipMode::Gentle
    }
}

/// What can hold a break back until it's over.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeferSignal {
    Away,
    Video,
    Call,
    Focus,
    Apps,
}

impl DeferSignal {
    pub const ALL: [DeferSignal; 5] = [DeferSignal::Away, DeferSignal::Video, DeferSignal::Call, DeferSignal::Focus, DeferSignal::Apps];

    pub fn as_str(self) -> &'static str {
        match self {
            DeferSignal::Away => "away",
            DeferSignal::Video => "video",
            DeferSignal::Call => "call",
            DeferSignal::Focus => "focus",
            DeferSignal::Apps => "apps",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|s| s.as_str() == value)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakTiming {
    pub enabled: bool,
    /// Active minutes between breaks of this kind.
    pub every_minutes: i64,
    pub duration_seconds: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeferFlags {
    pub away: bool,
    pub video: bool,
    pub call: bool,
    pub focus: bool,
    pub apps: bool,
}

impl DeferFlags {
    pub fn get(&self, signal: DeferSignal) -> bool {
        match signal {
            DeferSignal::Away => self.away,
            DeferSignal::Video => self.video,
            DeferSignal::Call => self.call,
            DeferSignal::Focus => self.focus,
            DeferSignal::Apps => self.apps,
        }
    }

    pub fn set(&mut self, signal: DeferSignal, value: bool) {
        match signal {
            DeferSignal::Away => self.away = value,
            DeferSignal::Video => self.video = value,
            DeferSignal::Call => self.call = value,
            DeferSignal::Focus => self.focus = value,
            DeferSignal::Apps => self.apps = value,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeferApp {
    pub bundle_id: String,
    pub name: String,
}

/// The typed-sentence way out that works in every skip mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmergencyExitSettings {
    /// Emergency exits allowed per day; 0 turns them off.
    pub per_day: i64,
    /// How long breaks pause after one.
    pub pause_minutes: i64,
}

pub const EMERGENCY_PHRASE: &str = "I need my screen back right now";
pub const EMERGENCY_PER_DAY_RANGE: (i64, i64) = (0, 10);
pub const EMERGENCY_PAUSE_RANGE: (i64, i64) = (5, 120);

impl Default for EmergencyExitSettings {
    fn default() -> Self {
        EmergencyExitSettings { per_day: 3, pause_minutes: 30 }
    }
}

fn normalize_phrase(text: &str) -> String {
    let replaced: String = text.trim().to_lowercase().chars().map(|c| if c == '‘' || c == '’' { '\'' } else { c }).collect();
    let collapsed = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.trim_end_matches(['.', '!']).to_string()
}

/// Typed out, give or take case, spacing and a closing full stop.
pub fn matches_emergency_phrase(typed: &str) -> bool {
    normalize_phrase(typed) == normalize_phrase(EMERGENCY_PHRASE)
}

pub fn clamp_emergency_exit(per_day: f64, pause_minutes: f64) -> EmergencyExitSettings {
    EmergencyExitSettings {
        per_day: clamp_round(per_day, EMERGENCY_PER_DAY_RANGE.0, EMERGENCY_PER_DAY_RANGE.1),
        pause_minutes: clamp_round(pause_minutes, EMERGENCY_PAUSE_RANGE.0, EMERGENCY_PAUSE_RANGE.1),
    }
}

pub fn sanitize_emergency_exit(value: &Value) -> EmergencyExitSettings {
    let d = EmergencyExitSettings::default();
    let Some(map) = record(value) else { return d };
    clamp_emergency_exit(
        num_of(map, "perDay").unwrap_or(d.per_day as f64),
        num_of(map, "pauseMinutes").unwrap_or(d.pause_minutes as f64),
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakSettings {
    pub enabled: bool,
    pub eye: BreakTiming,
    pub long: BreakTiming,
    /// When breaks run at all; outside it nothing is counted.
    pub schedule: Schedule,
    /// `away` credits time away as a break; the rest hold a due break until they end.
    pub defer: DeferFlags,
    /// Apps that hold a break back while they're in front.
    pub defer_apps: Vec<DeferApp>,
    pub skip_mode: SkipMode,
    /// What the negotiator is told about this user's breaks.
    pub instructions: String,
    /// Keep the break screen out of screenshots, recordings and screen shares.
    pub hide_from_screen_sharing: bool,
    pub emergency: EmergencyExitSettings,
    /// No keyboard or mouse input this long counts as stepped away: the count
    /// stops, and time away can be credited as a break.
    pub away_after_seconds: i64,
    /// Eye breaks close in one click whatever the skip mode, logged as skipped.
    pub soft_eye: bool,
    /// How long the "break in N seconds" notification shows before each kind
    /// starts; 0 starts the break with no warning.
    pub warn_seconds: WarnSeconds,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WarnSeconds {
    pub eye: i64,
    pub long: i64,
}

impl WarnSeconds {
    pub fn get(&self, kind: BreakKind) -> i64 {
        match kind {
            BreakKind::Eye => self.eye,
            BreakKind::Long => self.long,
        }
    }

    pub fn set(&mut self, kind: BreakKind, seconds: i64) {
        match kind {
            BreakKind::Eye => self.eye = seconds,
            BreakKind::Long => self.long = seconds,
        }
    }
}

pub const DEFAULT_WARN_SECONDS: WarnSeconds = WarnSeconds { eye: 10, long: 30 };
pub const WARN_SECONDS_RANGE: (i64, i64) = (0, 300);

pub fn clamp_warn_seconds(seconds: f64) -> i64 {
    clamp_round(seconds, WARN_SECONDS_RANGE.0, WARN_SECONDS_RANGE.1)
}

impl BreakSettings {
    pub fn timing(&self, kind: BreakKind) -> &BreakTiming {
        match kind {
            BreakKind::Eye => &self.eye,
            BreakKind::Long => &self.long,
        }
    }

    pub fn timing_mut(&mut self, kind: BreakKind) -> &mut BreakTiming {
        match kind {
            BreakKind::Eye => &mut self.eye,
            BreakKind::Long => &mut self.long,
        }
    }

    /// The away threshold the engine uses, never under the floor for the
    /// current eye-break length, however the settings were built.
    pub fn away_after_ms(&self) -> i64 {
        self.away_after_seconds.max(away_after_floor(self.eye.duration_seconds)) * 1000
    }

    pub fn warning_ms(&self, kind: BreakKind) -> i64 {
        self.warn_seconds.get(kind) * 1000
    }
}

pub const DEFAULT_AWAY_AFTER_SECONDS: i64 = 120;
pub const MAX_AWAY_AFTER_SECONDS: i64 = 1800;
/// At or below the eye-break length, any quiet reading or thinking was logged
/// as an eye break taken (790 "stepped away" to 4 shown), so the threshold
/// stays at least this far above it.
const AWAY_AFTER_MARGIN_SECONDS: i64 = 30;
const MIN_AWAY_AFTER_SECONDS: i64 = 60;

/// The lowest away threshold allowed with an eye break of this length.
pub fn away_after_floor(eye_duration_seconds: i64) -> i64 {
    (eye_duration_seconds + AWAY_AFTER_MARGIN_SECONDS).max(MIN_AWAY_AFTER_SECONDS)
}

pub fn clamp_away_after(seconds: f64, eye_duration_seconds: i64) -> i64 {
    clamp_round(seconds, away_after_floor(eye_duration_seconds), MAX_AWAY_AFTER_SECONDS)
}

pub const MAX_BREAK_INSTRUCTIONS: usize = 1000;

pub fn break_ranges(kind: BreakKind) -> ((i64, i64), (i64, i64)) {
    match kind {
        BreakKind::Eye => ((5, 120), (10, 300)),
        BreakKind::Long => ((20, 240), (60, 1800)),
    }
}

impl Default for BreakSettings {
    fn default() -> Self {
        BreakSettings {
            // Off until the user turns it on: a full-screen break nobody asked for is hostile.
            enabled: false,
            eye: BreakTiming { enabled: true, every_minutes: 20, duration_seconds: 20 },
            long: BreakTiming { enabled: true, every_minutes: 60, duration_seconds: 300 },
            schedule: Schedule::default(),
            defer: DeferFlags { away: true, video: true, call: true, focus: true, apps: true },
            defer_apps: vec![],
            skip_mode: SkipMode::Balanced,
            instructions: String::new(),
            hide_from_screen_sharing: true,
            emergency: EmergencyExitSettings::default(),
            away_after_seconds: DEFAULT_AWAY_AFTER_SECONDS,
            soft_eye: false,
            warn_seconds: DEFAULT_WARN_SECONDS,
        }
    }
}

pub fn clamp_timing(kind: BreakKind, enabled: bool, every_minutes: f64, duration_seconds: f64) -> BreakTiming {
    let (every, duration) = break_ranges(kind);
    BreakTiming {
        enabled,
        every_minutes: clamp_round(every_minutes, every.0, every.1),
        duration_seconds: clamp_round(duration_seconds, duration.0, duration.1),
    }
}

fn sanitize_timing(kind: BreakKind, value: Option<&Value>) -> BreakTiming {
    let fallback = *BreakSettings::default().timing(kind);
    let Some(map) = value.and_then(record) else { return fallback };
    clamp_timing(
        kind,
        bool_of(map, "enabled").unwrap_or(fallback.enabled),
        num_of(map, "everyMinutes").unwrap_or(fallback.every_minutes as f64),
        num_of(map, "durationSeconds").unwrap_or(fallback.duration_seconds as f64),
    )
}

pub fn sanitize_break_settings(value: &Value) -> BreakSettings {
    let d = BreakSettings::default();
    let Some(map) = record(value) else { return d };

    let defer_raw = map.get("defer").and_then(record);
    let mut defer = d.defer;
    for signal in DeferSignal::ALL {
        if let Some(v) = defer_raw.and_then(|m| bool_of(m, signal.as_str())) {
            defer.set(signal, v);
        }
    }
    let defer_apps = map
        .get("deferApps")
        .and_then(Value::as_array)
        .map(|apps| {
            apps.iter()
                .filter_map(|entry| {
                    let m = record(entry)?;
                    let bundle_id = str_of(m, "bundleId").filter(|b| !b.is_empty())?;
                    Some(DeferApp { bundle_id: bundle_id.into(), name: str_of(m, "name").unwrap_or(bundle_id).into() })
                })
                .collect()
        })
        .unwrap_or_default();

    let eye = sanitize_timing(BreakKind::Eye, map.get("eye"));
    BreakSettings {
        enabled: bool_of(map, "enabled") == Some(true),
        eye,
        long: sanitize_timing(BreakKind::Long, map.get("long")),
        schedule: sanitize_schedule(map.get("schedule").unwrap_or(&Value::Null)),
        defer,
        defer_apps,
        skip_mode: str_of(map, "skipMode").and_then(SkipMode::parse).unwrap_or(d.skip_mode),
        instructions: str_of(map, "instructions")
            .map(|s| slice_chars(s.trim(), MAX_BREAK_INSTRUCTIONS))
            .unwrap_or_default(),
        hide_from_screen_sharing: bool_of(map, "hideFromScreenSharing").unwrap_or(d.hide_from_screen_sharing),
        emergency: sanitize_emergency_exit(map.get("emergency").unwrap_or(&Value::Null)),
        away_after_seconds: clamp_away_after(
            num_of(map, "awayAfterSeconds").unwrap_or(d.away_after_seconds as f64),
            eye.duration_seconds,
        ),
        soft_eye: bool_of(map, "softEye").unwrap_or(d.soft_eye),
        warn_seconds: sanitize_warn_seconds(map.get("warnSeconds")),
    }
}

fn sanitize_warn_seconds(value: Option<&Value>) -> WarnSeconds {
    let map = value.and_then(record);
    let mut warn = DEFAULT_WARN_SECONDS;
    for kind in [BreakKind::Eye, BreakKind::Long] {
        let key = if kind == BreakKind::Eye { "eye" } else { "long" };
        if let Some(seconds) = map.and_then(|m| num_of(m, key)) {
            warn.set(kind, clamp_warn_seconds(seconds));
        }
    }
    warn
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emergency_phrase_is_forgiving_about_form_only() {
        assert!(matches_emergency_phrase("  i need my   screen back right now! "));
        assert!(matches_emergency_phrase("I need my screen back right now."));
        assert!(!matches_emergency_phrase("I need my screen"));
    }

    #[test]
    fn sanitize_clamps_and_defaults() {
        let s = sanitize_break_settings(&serde_json::json!({
            "enabled": true,
            "eye": { "everyMinutes": 1, "durationSeconds": 9999 },
            "defer": { "video": false },
            "deferApps": [{ "bundleId": "com.a" }, { "name": "x" }],
            "skipMode": "nope",
            "emergency": { "perDay": 50 }
        }));
        assert!(s.enabled);
        assert_eq!(s.eye.every_minutes, 5);
        assert_eq!(s.eye.duration_seconds, 300);
        assert!(!s.defer.video && s.defer.call);
        assert_eq!(s.defer_apps, vec![DeferApp { bundle_id: "com.a".into(), name: "com.a".into() }]);
        assert_eq!(s.skip_mode, SkipMode::Balanced);
        assert_eq!(s.emergency.per_day, 10);
    }

    #[test]
    fn away_after_defaults_and_keeps_above_the_eye_break() {
        let old = sanitize_break_settings(&serde_json::json!({ "enabled": true }));
        assert_eq!(old.away_after_seconds, 120);

        let low = sanitize_break_settings(&serde_json::json!({ "awayAfterSeconds": 5 }));
        assert_eq!(low.away_after_seconds, 60);

        let long_eye = sanitize_break_settings(&serde_json::json!({
            "eye": { "durationSeconds": 90 },
            "awayAfterSeconds": 60
        }));
        assert_eq!(long_eye.away_after_seconds, 120);

        let high = sanitize_break_settings(&serde_json::json!({ "awayAfterSeconds": 99999 }));
        assert_eq!(high.away_after_seconds, MAX_AWAY_AFTER_SECONDS);

        let built = BreakSettings { away_after_seconds: 1, ..BreakSettings::default() };
        assert_eq!(built.away_after_ms(), 60_000);
    }
}
