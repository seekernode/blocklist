//! Everything a screen or the agent needs to know about breaks, as one value,
//! and a plain-text rendering of it for the agent's state.

use serde::Serialize;

use super::edit::{defer_words, describe_seconds, skip_mode_words};
use super::engine::{can_skip, next_break, pending_kind, postpones_left, BreakClock, BreakPhase, NextBreak};
use super::ideas::{idea_for, BreakIdea};
use super::log::{summarize_day, BreakDay, BreakRecord};
use super::settings::{BreakKind, BreakSettings, DeferSignal};
use crate::summaries::describe_schedule;
use crate::time::{at_ms, start_of_day_ms, Now};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BreaksView {
    pub settings: BreakSettings,
    pub phase: BreakPhase,
    pub paused_until_ms: Option<i64>,
    /// If the user keeps working without a pause.
    pub next: Option<NextBreak>,
    /// `None` is unlimited.
    pub postpones_left: Option<u32>,
    pub can_skip: bool,
    /// Emergency exits still allowed today; 0 when they're off or used up.
    pub emergency_left: i64,
    /// What to do during the break on screen, if one is.
    pub idea: Option<BreakIdea>,
    pub today: BreakDay,
    /// Today's records, newest first.
    pub recent: Vec<BreakRecord>,
}

/// `now` supplies the local offset for "today".
pub fn build_breaks_view(settings: &BreakSettings, clock: &BreakClock, log: &[BreakRecord], now: &Now) -> BreaksView {
    let now_ms = now.timestamp_millis();
    let since = start_of_day_ms(&at_ms(now, now_ms));
    let today = summarize_day(log, since);
    let paused = clock.paused_until_ms.is_some_and(|until| until > now_ms);
    BreaksView {
        settings: settings.clone(),
        phase: clock.phase.clone(),
        paused_until_ms: if paused { clock.paused_until_ms } else { None },
        next: if settings.enabled && !paused { next_break(clock, settings, now_ms) } else { None },
        postpones_left: postpones_left(clock, settings),
        can_skip: can_skip(settings, pending_kind(clock)),
        emergency_left: (settings.emergency.per_day - today.emergency).max(0),
        idea: match clock.phase {
            BreakPhase::OnBreak { kind, started_at_ms, .. } => Some(idea_for(kind, started_at_ms)),
            _ => None,
        },
        today,
        recent: log.iter().filter(|r| r.at_ms >= since).rev().cloned().collect(),
    }
}

fn warn_words(seconds: i64) -> String {
    if seconds == 0 { "none".into() } else { describe_seconds(seconds) }
}

fn minutes_from(now_ms: i64, at: i64) -> String {
    format!("{} min", (((at - now_ms) as f64) / 60_000.0).round().max(0.0) as i64)
}

/// A few lines for the agent's state.
pub fn render_breaks_state(view: &BreaksView, now_ms: i64) -> String {
    let s = &view.settings;
    let mut lines = vec!["## Breaks".to_string()];
    if !s.enabled {
        lines.push("Breaks: off.".into());
    } else {
        let status = if let Some(until) = view.paused_until_ms {
            format!("paused for {}", minutes_from(now_ms, until))
        } else {
            match &view.phase {
                BreakPhase::OnBreak { kind, .. } => format!("on a {} now", kind.words()),
                BreakPhase::Deferred { kind, reason, .. } => format!("a {} is waiting because {reason}", kind.words()),
                _ => match view.next {
                    Some(next) => format!("next {} in about {}", next.kind.words(), minutes_from(now_ms, next.at_ms)),
                    None => "no break kinds on".into(),
                },
            }
        };
        lines.push(format!("Breaks: on; {status}."));
    }
    for kind in [BreakKind::Eye, BreakKind::Long] {
        let t = s.timing(kind);
        lines.push(format!(
            "- {}: {}",
            kind.words(),
            if t.enabled {
                format!("every {} active min for {}", t.every_minutes, describe_seconds(t.duration_seconds))
            } else {
                "off".into()
            }
        ));
    }
    lines.push(format!("- runs {}", describe_schedule(&s.schedule)));
    let holds: Vec<String> = DeferSignal::ALL
        .iter()
        .map(|sig| format!("{} {}", defer_words(*sig), if s.defer.get(*sig) { "on" } else { "off" }))
        .collect();
    lines.push(format!("- holds: {}", holds.join("; ")));
    lines.push(format!(
        "- warning before a break: eye {}, long {}",
        warn_words(s.warn_seconds.eye),
        warn_words(s.warn_seconds.long)
    ));
    lines.push(format!("- stepped away after: {} without keyboard or mouse input", describe_seconds(s.away_after_seconds)));
    if !s.defer_apps.is_empty() {
        let names: Vec<&str> = s.defer_apps.iter().map(|a| a.name.as_str()).collect();
        lines.push(format!("- waits for apps: {}", names.join(", ")));
    }
    lines.push(format!("- getting out of a break: {}", skip_mode_words(s.skip_mode)));
    lines.push(if s.emergency.per_day > 0 {
        format!(
            "- emergency exits (user only, typed on the break screen, any mode): {} a day, {} left today; breaks then pause {} min",
            s.emergency.per_day, view.emergency_left, s.emergency.pause_minutes
        )
    } else {
        "- emergency exits: off".into()
    });
    lines.push(format!(
        "- break screen in screen shares: {}",
        if s.hide_from_screen_sharing { "hidden" } else { "visible" }
    ));
    if !s.instructions.trim().is_empty() {
        let one_line = s.instructions.split_whitespace().collect::<Vec<_>>().join(" ");
        lines.push(format!("- break negotiator instructions: {one_line}"));
    }
    let d = view.today;
    lines.push(format!(
        "- today: {} taken, {} by stepping away, {} postponed, {} skipped, {} emergency exits",
        d.taken, d.natural, d.postponed, d.skipped, d.emergency
    ));
    lines.join("\n")
}
