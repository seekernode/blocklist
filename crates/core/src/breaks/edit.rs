//! One change to breaks, as the Breaks screen, the menu bar and the in-app
//! agent all express it. Settings edits fold onto `BreakSettings` here; the
//! runtime ones act on the running clock, which only the break service holds.

use serde::{Deserialize, Serialize};

use super::settings::{
    clamp_away_after, clamp_emergency_exit, clamp_warn_seconds, clamp_timing, matches_emergency_phrase, BreakKind, BreakSettings,
    DeferApp, DeferSignal, SkipMode, EMERGENCY_PAUSE_RANGE, EMERGENCY_PER_DAY_RANGE, EMERGENCY_PHRASE, MAX_BREAK_INSTRUCTIONS,
};
use crate::json::{js_round, slice_chars};
use crate::schedule::{Schedule, ScheduleMode};
use crate::summaries::{describe_schedule, join_words, num_text};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum BreakEdit {
    SetBreaksEnabled { enabled: bool },
    #[serde(rename_all = "camelCase")]
    SetBreakTiming {
        kind: BreakKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        enabled: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        every_minutes: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration_seconds: Option<f64>,
    },
    SetBreakSchedule { schedule: Schedule },
    SetDeferSignal { signal: DeferSignal, enabled: bool },
    SetDeferApps { apps: Vec<DeferApp> },
    /// `app` is a name or bundle id; the validator resolves it to the installed app.
    AddDeferApp {
        app: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
    },
    /// Matches the app's name or bundle id, case-insensitively.
    RemoveDeferApp { app: String },
    SetSkipMode { mode: SkipMode },
    SetBreakInstructions { instructions: String },
    SetHideFromScreenSharing { enabled: bool },
    /// Idle time that counts as stepped away; held above the eye-break length.
    SetAwayAfter { seconds: f64 },
    /// Eye breaks close in one click, whatever the skip mode.
    SetSoftEye { enabled: bool },
    /// Seconds of notice before this kind of break starts; 0 gives none.
    SetBreakWarning { kind: BreakKind, seconds: f64 },
    /// perDay 0 turns emergency exits off. Give only what changes.
    #[serde(rename_all = "camelCase")]
    SetEmergencyExit {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        per_day: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pause_minutes: Option<f64>,
    },
    PauseBreaks { minutes: f64 },
    ResumeBreaks,
    TakeBreakNow { kind: BreakKind },
    /// The break in hand, within the skip mode's own limits.
    PostponeBreak { minutes: f64 },
    SkipBreak,
    /// Ends the break in hand whatever the skip mode; the user only, with the sentence typed out.
    EmergencyExit { phrase: String },
}

pub const MAX_BREAK_PAUSE_MINUTES: i64 = 720;
pub const MAX_POSTPONE_MINUTES: i64 = 60;

impl BreakEdit {
    /// Edits that act on the saved settings rather than the running clock.
    pub fn is_settings_edit(&self) -> bool {
        !matches!(
            self,
            BreakEdit::PauseBreaks { .. }
                | BreakEdit::ResumeBreaks
                | BreakEdit::TakeBreakNow { .. }
                | BreakEdit::PostponeBreak { .. }
                | BreakEdit::SkipBreak
                | BreakEdit::EmergencyExit { .. }
        )
    }
}

fn same_app(app: &DeferApp, query: &str) -> bool {
    let needle = query.trim().to_lowercase();
    app.bundle_id.to_lowercase() == needle || app.name.to_lowercase() == needle
}

fn unique_apps(apps: Vec<DeferApp>) -> Vec<DeferApp> {
    let mut seen = std::collections::HashSet::new();
    apps.into_iter().filter(|a| seen.insert(a.bundle_id.to_lowercase())).collect()
}

/// Folds a settings edit; runtime edits return the settings unchanged.
pub fn apply_break_edit(settings: &BreakSettings, edit: &BreakEdit) -> BreakSettings {
    let mut next = settings.clone();
    match edit {
        BreakEdit::SetBreaksEnabled { enabled } => next.enabled = *enabled,
        BreakEdit::SetBreakTiming { kind, enabled, every_minutes, duration_seconds } => {
            let current = *settings.timing(*kind);
            *next.timing_mut(*kind) = clamp_timing(
                *kind,
                enabled.unwrap_or(current.enabled),
                every_minutes.unwrap_or(current.every_minutes as f64),
                duration_seconds.unwrap_or(current.duration_seconds as f64),
            );
            next.away_after_seconds = clamp_away_after(next.away_after_seconds as f64, next.eye.duration_seconds);
        }
        BreakEdit::SetBreakSchedule { schedule } => next.schedule = schedule.clone(),
        BreakEdit::SetDeferSignal { signal, enabled } => next.defer.set(*signal, *enabled),
        BreakEdit::SetDeferApps { apps } => next.defer_apps = unique_apps(apps.clone()),
        BreakEdit::AddDeferApp { app, name } => {
            let mut apps = settings.defer_apps.clone();
            apps.push(DeferApp { bundle_id: app.clone(), name: name.clone().unwrap_or_else(|| app.clone()) });
            next.defer_apps = unique_apps(apps);
        }
        BreakEdit::RemoveDeferApp { app } => next.defer_apps.retain(|a| !same_app(a, app)),
        BreakEdit::SetSkipMode { mode } => next.skip_mode = *mode,
        BreakEdit::SetBreakInstructions { instructions } => {
            next.instructions = slice_chars(instructions.trim(), MAX_BREAK_INSTRUCTIONS)
        }
        BreakEdit::SetHideFromScreenSharing { enabled } => next.hide_from_screen_sharing = *enabled,
        BreakEdit::SetAwayAfter { seconds } => {
            next.away_after_seconds = clamp_away_after(*seconds, settings.eye.duration_seconds)
        }
        BreakEdit::SetSoftEye { enabled } => next.soft_eye = *enabled,
        BreakEdit::SetBreakWarning { kind, seconds } => next.warn_seconds.set(*kind, clamp_warn_seconds(*seconds)),
        BreakEdit::SetEmergencyExit { per_day, pause_minutes } => {
            next.emergency = clamp_emergency_exit(
                per_day.unwrap_or(settings.emergency.per_day as f64),
                pause_minutes.unwrap_or(settings.emergency.pause_minutes as f64),
            )
        }
        _ => {}
    }
    next
}

pub fn skip_mode_words(mode: SkipMode) -> &'static str {
    match mode {
        SkipMode::Gentle => "gentle (postpone or skip any time)",
        SkipMode::Balanced => "balanced (postpone twice, no skipping)",
        SkipMode::Strict => "strict (postpone once, no skipping)",
        SkipMode::Negotiate => "negotiate (the AI decides)",
    }
}

pub fn defer_words(signal: DeferSignal) -> &'static str {
    match signal {
        DeferSignal::Away => "time away counts as a break",
        DeferSignal::Video => "wait while video plays",
        DeferSignal::Call => "wait during calls",
        DeferSignal::Focus => "wait while Focus is on",
        DeferSignal::Apps => "wait while chosen apps are in front",
    }
}

/// "20 s", "5 min", "1 min 30 s".
pub fn describe_seconds(seconds: i64) -> String {
    if seconds < 60 {
        return format!("{seconds} s");
    }
    let (minutes, rest) = (seconds / 60, seconds % 60);
    if rest == 0 { format!("{minutes} min") } else { format!("{minutes} min {rest} s") }
}

pub fn describe_break_edit(edit: &BreakEdit) -> String {
    match edit {
        BreakEdit::SetBreaksEnabled { enabled } => {
            if *enabled { "Turned breaks on.".into() } else { "Turned breaks off.".into() }
        }
        BreakEdit::SetBreakTiming { kind, enabled, every_minutes, duration_seconds } => {
            let mut parts = vec![];
            if let Some(e) = enabled {
                parts.push(if *e { "on".to_string() } else { "off".to_string() });
            }
            if let Some(m) = every_minutes {
                parts.push(format!("every {} min", num_text(*m)));
            }
            if let Some(d) = duration_seconds {
                parts.push(format!("for {}", describe_seconds(*d as i64)));
            }
            format!("Set the {}: {}.", kind.words(), join_words(&parts))
        }
        BreakEdit::SetBreakSchedule { schedule } => format!("Breaks run {}.", describe_schedule(schedule)),
        BreakEdit::SetDeferSignal { signal, enabled } => {
            format!("{}: {}.", if *enabled { "Turned on" } else { "Turned off" }, defer_words(*signal))
        }
        BreakEdit::SetDeferApps { apps } => {
            if apps.is_empty() {
                "No apps hold breaks back.".into()
            } else {
                let names: Vec<String> = apps.iter().map(|a| a.name.clone()).collect();
                format!("Breaks wait while {} {} in front.", join_words(&names), if apps.len() == 1 { "is" } else { "are" })
            }
        }
        BreakEdit::AddDeferApp { app, name } => format!("Breaks wait while {} is in front.", name.as_deref().unwrap_or(app)),
        BreakEdit::RemoveDeferApp { app } => format!("Breaks no longer wait for {app}."),
        BreakEdit::SetSkipMode { mode } => format!("Getting out of a break: {}.", skip_mode_words(*mode)),
        BreakEdit::SetBreakInstructions { instructions } => {
            if instructions.trim().is_empty() {
                "Cleared the break negotiator's instructions.".into()
            } else {
                "Updated the break negotiator's instructions.".into()
            }
        }
        BreakEdit::SetHideFromScreenSharing { enabled } => {
            if *enabled {
                "The break screen is hidden from screen sharing.".into()
            } else {
                "The break screen shows in screen sharing.".into()
            }
        }
        BreakEdit::SetSoftEye { enabled } => {
            if *enabled {
                "Eye breaks now close in one click.".into()
            } else {
                "Eye breaks follow the skip mode again.".into()
            }
        }
        BreakEdit::SetBreakWarning { kind, seconds } => {
            let breaks = if *kind == BreakKind::Eye { "Eye breaks" } else { "Long breaks" };
            match clamp_warn_seconds(*seconds) {
                0 => format!("{breaks} now start with no warning."),
                s => format!("{breaks} now warn {} ahead.", describe_seconds(s)),
            }
        }
        BreakEdit::SetAwayAfter { seconds } => {
            format!("No input for {} now counts as stepped away.", describe_seconds(js_round(*seconds)))
        }
        BreakEdit::SetEmergencyExit { per_day, pause_minutes } => {
            let mut parts = vec![];
            if let Some(d) = per_day {
                parts.push(if *d <= 0.0 { "off".to_string() } else { format!("{} a day", js_round(*d)) });
            }
            if let Some(p) = pause_minutes {
                parts.push(format!("then breaks pause {} min", js_round(*p)));
            }
            format!("Emergency exits: {}.", join_words(&parts))
        }
        BreakEdit::EmergencyExit { .. } => "Used an emergency exit.".into(),
        BreakEdit::PauseBreaks { minutes } => format!("Paused breaks for {} min.", num_text(*minutes)),
        BreakEdit::ResumeBreaks => "Resumed breaks.".into(),
        BreakEdit::TakeBreakNow { kind } => format!("Started {} {}.", if *kind == BreakKind::Eye { "an" } else { "a" }, kind.words()),
        BreakEdit::PostponeBreak { minutes } => format!("Postponed the break {} min.", js_round(*minutes)),
        BreakEdit::SkipBreak => "Skipped the break.".into(),
    }
}

/// Refuses edits that could never work; `None` when the edit is fine.
pub fn check_break_edit(edit: &BreakEdit) -> Option<String> {
    match edit {
        BreakEdit::PauseBreaks { minutes } => {
            let m = js_round(*minutes);
            (!(1..=MAX_BREAK_PAUSE_MINUTES).contains(&m))
                .then(|| format!("Pause breaks for between 1 and {MAX_BREAK_PAUSE_MINUTES} minutes."))
        }
        BreakEdit::PostponeBreak { minutes } => {
            let m = js_round(*minutes);
            (!(1..=MAX_POSTPONE_MINUTES).contains(&m))
                .then(|| format!("Postpone a break for between 1 and {MAX_POSTPONE_MINUTES} minutes."))
        }
        BreakEdit::SetEmergencyExit { per_day, pause_minutes } => {
            let (min_day, max_day) = EMERGENCY_PER_DAY_RANGE;
            let (min_pause, max_pause) = EMERGENCY_PAUSE_RANGE;
            if per_day.is_some_and(|d| d < min_day as f64 || d > max_day as f64) {
                return Some(format!("Allow between {min_day} and {max_day} emergency exits a day."));
            }
            if pause_minutes.is_some_and(|p| p < min_pause as f64 || p > max_pause as f64) {
                return Some(format!(
                    "Pause breaks for between {min_pause} and {max_pause} minutes after an emergency exit."
                ));
            }
            None
        }
        BreakEdit::EmergencyExit { phrase } if !matches_emergency_phrase(phrase) => {
            Some(format!("Type \"{EMERGENCY_PHRASE}\" to use an emergency exit."))
        }
        BreakEdit::SetBreakSchedule { schedule } if schedule.mode != ScheduleMode::Always && schedule.windows.is_empty() => {
            Some("A schedule needs at least one time window.".into())
        }
        _ => None,
    }
}
