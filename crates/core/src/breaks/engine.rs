//! The break clock: a pure state machine stepped once a second by the break
//! service, the way Stretchly's `BreaksPlanner` drives its scheduler.
//!
//! - Only *active* time counts. Away from the keyboard for the "away after"
//!   setting (2 min by default) or more, or a locked screen, stops the count.
//! - Away long enough counts as the break itself (a "natural break"): long
//!   enough for an eye break resets the eye count; long enough for a long break
//!   resets both.
//! - A due break first gets a short heads-up, then starts. While something
//!   holds it back (video, a call, Focus, a chosen app) it waits, as long as
//!   that lasts, and starts once it's over.
//! - A long break also counts as an eye break.

use serde::{Deserialize, Serialize};

use super::log::BreakOutcome;
use super::settings::{BreakKind, BreakSettings};
use crate::json::js_round;

/// A gap between ticks this long means the Mac slept: treat it as time away.
const SLEEP_GAP_MS: i64 = 30_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum BreakPhase {
    Working,
    #[serde(rename_all = "camelCase")]
    Deferred { kind: BreakKind, reason: String, since_ms: i64 },
    #[serde(rename_all = "camelCase")]
    Warning { kind: BreakKind, ends_at_ms: i64 },
    #[serde(rename_all = "camelCase")]
    OnBreak { kind: BreakKind, started_at_ms: i64, ends_at_ms: i64 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakClock {
    /// Active time since the last eye (or long) break.
    pub eye_active_ms: i64,
    /// Active time since the last long break.
    pub long_active_ms: i64,
    /// A postponed break isn't due again before this.
    pub postponed_until_ms: Option<i64>,
    /// Postpones spent on the break now due; reset when a break is taken or skipped.
    pub postpones_used: u32,
    pub paused_until_ms: Option<i64>,
    /// When the current stretch away began, or `None` while active.
    pub away_since_ms: Option<i64>,
    pub phase: BreakPhase,
    pub last_tick_ms: Option<i64>,
}

impl Default for BreakClock {
    fn default() -> Self {
        BreakClock {
            eye_active_ms: 0,
            long_active_ms: 0,
            postponed_until_ms: None,
            postpones_used: 0,
            paused_until_ms: None,
            away_since_ms: None,
            phase: BreakPhase::Working,
            last_tick_ms: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityInput {
    pub idle_seconds: f64,
    pub locked: bool,
    /// Why a due break should wait right now, or `None`. From `signals::hold_reason`.
    pub hold_reason: Option<String>,
    /// Whether the break schedule covers this moment.
    pub in_hours: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum BreakEvent {
    #[serde(rename_all = "camelCase")]
    Warn { kind: BreakKind, ends_at_ms: i64 },
    CancelWarning,
    Hold { kind: BreakKind, reason: String },
    #[serde(rename_all = "camelCase")]
    Start { kind: BreakKind, ends_at_ms: i64 },
    End {
        kind: BreakKind,
        outcome: BreakOutcome,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Step {
    pub clock: BreakClock,
    pub events: Vec<BreakEvent>,
}

pub type Action = Result<Step, String>;

/// The break that's due now, ignoring postpones; long wins because it covers the eye break.
fn due_kind(clock: &BreakClock, settings: &BreakSettings) -> Option<BreakKind> {
    if settings.long.enabled && clock.long_active_ms >= settings.long.every_minutes * 60_000 {
        return Some(BreakKind::Long);
    }
    if settings.eye.enabled && clock.eye_active_ms >= settings.eye.every_minutes * 60_000 {
        return Some(BreakKind::Eye);
    }
    None
}

/// Counts after a break of `kind` is over, however it ended.
fn after_break(clock: &BreakClock, kind: BreakKind) -> BreakClock {
    BreakClock {
        eye_active_ms: 0,
        long_active_ms: if kind == BreakKind::Long { 0 } else { clock.long_active_ms },
        postponed_until_ms: None,
        postpones_used: 0,
        phase: BreakPhase::Working,
        ..clock.clone()
    }
}

fn end_events(clock: &BreakClock, outcome: BreakOutcome) -> Vec<BreakEvent> {
    match clock.phase {
        BreakPhase::OnBreak { kind, .. } => vec![BreakEvent::End { kind, outcome, detail: None }],
        BreakPhase::Warning { .. } => vec![BreakEvent::CancelWarning],
        _ => vec![],
    }
}

pub fn tick(clock: &BreakClock, settings: &BreakSettings, input: &ActivityInput, now_ms: i64) -> Step {
    let gap = clock.last_tick_ms.map(|last| (now_ms - last).max(0)).unwrap_or(0);
    let slept = gap >= SLEEP_GAP_MS;
    let mut next = BreakClock { last_tick_ms: Some(now_ms), ..clock.clone() };
    let mut events = vec![];

    let paused = next.paused_until_ms.is_some_and(|until| now_ms < until);
    if next.paused_until_ms.is_some() && !paused {
        next.paused_until_ms = None;
    }

    // Off, paused, or outside the hours: nothing counts, and nothing is shown.
    if !settings.enabled || paused || !input.in_hours {
        events.extend(end_events(&next, BreakOutcome::Cancelled));
        next.phase = BreakPhase::Working;
        next.away_since_ms = None;
        return Step { clock: next, events };
    }

    // Away: idle, locked, or asleep since the last tick.
    let away = slept || input.locked || input.idle_seconds * 1000.0 >= settings.away_after_ms() as f64;
    if away && next.away_since_ms.is_none() {
        let since = if slept {
            clock.last_tick_ms.unwrap_or(now_ms)
        } else {
            now_ms - (input.idle_seconds * 1000.0) as i64
        };
        next.away_since_ms = Some(since.min(now_ms));
    } else if !away && next.away_since_ms.is_some() {
        next.away_since_ms = None;
    }
    let away_ms = next.away_since_ms.map(|since| now_ms - since).unwrap_or(0);

    // A break in progress runs to its end, whatever else happens.
    if let BreakPhase::OnBreak { kind, ends_at_ms, .. } = next.phase {
        if now_ms >= ends_at_ms {
            events.push(BreakEvent::End { kind, outcome: BreakOutcome::Taken, detail: None });
            next = after_break(&next, kind);
        }
        return Step { clock: next, events };
    }

    // Time away long enough is the break.
    if settings.defer.away && away {
        let long_done =
            settings.long.enabled && next.long_active_ms > 0 && away_ms >= settings.long.duration_seconds * 1000;
        let eye_done = next.eye_active_ms > 0 && away_ms >= settings.eye.duration_seconds * 1000;
        if long_done || eye_done {
            let kind = if long_done { BreakKind::Long } else { BreakKind::Eye };
            events.extend(end_events(&next, BreakOutcome::Natural));
            events.push(BreakEvent::End { kind, outcome: BreakOutcome::Natural, detail: None });
            next = after_break(&next, kind);
        }
    }

    if !away {
        let counted = gap.min(SLEEP_GAP_MS);
        next.eye_active_ms += counted;
        next.long_active_ms += counted;
    }

    let postponed = next.postponed_until_ms.is_some_and(|until| now_ms < until);
    let due = if postponed { None } else { due_kind(&next, settings) };
    let phase = next.phase.clone();

    let Some(due) = due else {
        if matches!(phase, BreakPhase::Warning { .. }) {
            events.push(BreakEvent::CancelWarning);
        }
        next.phase = BreakPhase::Working;
        return Step { clock: next, events };
    };

    if let Some(reason) = &input.hold_reason {
        if matches!(phase, BreakPhase::Warning { .. }) {
            events.push(BreakEvent::CancelWarning);
        }
        let already = matches!(&phase, BreakPhase::Deferred { reason: r, .. } if r == reason);
        if !already {
            events.push(BreakEvent::Hold { kind: due, reason: reason.clone() });
        }
        let since_ms = match phase {
            BreakPhase::Deferred { since_ms, .. } => since_ms,
            _ => now_ms,
        };
        next.phase = BreakPhase::Deferred { kind: due, reason: reason.clone(), since_ms };
        return Step { clock: next, events };
    }

    // Nobody to remind: wait until they're back.
    if away {
        return Step { clock: next, events };
    }

    if let BreakPhase::Warning { kind, ends_at_ms } = phase {
        if now_ms < ends_at_ms {
            return Step { clock: next, events };
        }
        return start_break(next, settings, kind, now_ms, events);
    }

    let lead_ms = settings.warning_ms(due);
    if lead_ms == 0 {
        return start_break(next, settings, due, now_ms, events);
    }
    let ends_at_ms = now_ms + lead_ms;
    events.push(BreakEvent::Warn { kind: due, ends_at_ms });
    next.phase = BreakPhase::Warning { kind: due, ends_at_ms };
    Step { clock: next, events }
}

fn start_break(clock: BreakClock, settings: &BreakSettings, kind: BreakKind, now_ms: i64, mut events: Vec<BreakEvent>) -> Step {
    let ends_at_ms = now_ms + settings.timing(kind).duration_seconds * 1000;
    events.push(BreakEvent::Start { kind, ends_at_ms });
    Step { clock: BreakClock { phase: BreakPhase::OnBreak { kind, started_at_ms: now_ms, ends_at_ms }, ..clock }, events }
}

// -- actions ----------------------------------------------------------------

/// The break the user is being asked to take: on screen, about to be, or held back.
pub fn pending_kind(clock: &BreakClock) -> Option<BreakKind> {
    match clock.phase {
        BreakPhase::Working => None,
        BreakPhase::Deferred { kind, .. } | BreakPhase::Warning { kind, .. } | BreakPhase::OnBreak { kind, .. } => Some(kind),
    }
}

pub fn take_break_now(clock: &BreakClock, settings: &BreakSettings, kind: BreakKind, now_ms: i64) -> Step {
    if matches!(clock.phase, BreakPhase::OnBreak { .. }) {
        return Step { clock: clock.clone(), events: vec![] };
    }
    let events = if matches!(clock.phase, BreakPhase::Warning { .. }) { vec![BreakEvent::CancelWarning] } else { vec![] };
    start_break(BreakClock { paused_until_ms: None, ..clock.clone() }, settings, kind, now_ms, events)
}

/// Postpones left for the pending break; `None` is unlimited.
pub fn postpones_left(clock: &BreakClock, settings: &BreakSettings) -> Option<u32> {
    settings.skip_mode.postpone_limit().map(|limit| limit.saturating_sub(clock.postpones_used))
}

/// Whether a break of `kind` can be skipped; `None` asks about breaks in general.
pub fn can_skip(settings: &BreakSettings, kind: Option<BreakKind>) -> bool {
    settings.skip_mode.can_skip() || (kind == Some(BreakKind::Eye) && settings.soft_eye)
}

fn with_detail(events: Vec<BreakEvent>, text: &str) -> Vec<BreakEvent> {
    events
        .into_iter()
        .map(|e| match e {
            BreakEvent::End { kind, outcome, .. } => BreakEvent::End { kind, outcome, detail: Some(text.into()) },
            other => other,
        })
        .collect()
}

/// Puts the pending break off. `force` is for a postpone the negotiator
/// granted, which doesn't spend one of the mode's own.
pub fn postpone_break(clock: &BreakClock, settings: &BreakSettings, minutes: f64, now_ms: i64, force: bool) -> Action {
    let kind = pending_kind(clock).ok_or("There's no break to postpone.")?;
    if !force && postpones_left(clock, settings) == Some(0) {
        return Err("No postpones left for this break.".into());
    }
    let mut events = end_events(clock, BreakOutcome::Postponed);
    if !matches!(clock.phase, BreakPhase::OnBreak { .. }) {
        events.push(BreakEvent::End { kind, outcome: BreakOutcome::Postponed, detail: None });
    }
    let rounded = js_round(minutes);
    Ok(Step {
        clock: BreakClock {
            postponed_until_ms: Some(now_ms + rounded.max(1) * 60_000),
            postpones_used: clock.postpones_used + if force { 0 } else { 1 },
            phase: BreakPhase::Working,
            ..clock.clone()
        },
        events: with_detail(events, &format!("{rounded} min")),
    })
}

/// Skips the pending break; it counts as over. `force` is for a granted skip.
pub fn skip_break(clock: &BreakClock, settings: &BreakSettings, force: bool) -> Action {
    let kind = pending_kind(clock).ok_or("There's no break to skip.")?;
    if !force && !can_skip(settings, Some(kind)) {
        return Err("This break can't be skipped.".into());
    }
    let mut events = end_events(clock, BreakOutcome::Skipped);
    if !matches!(clock.phase, BreakPhase::OnBreak { .. }) {
        events.push(BreakEvent::End { kind, outcome: BreakOutcome::Skipped, detail: None });
    }
    Ok(Step { clock: after_break(clock, kind), events })
}

/// Ends the pending break whatever the skip mode, and pauses breaks so the user
/// can finish what they were doing. The daily limit is the service's to check.
pub fn emergency_exit(clock: &BreakClock, pause_minutes: f64, now_ms: i64) -> Action {
    let kind = pending_kind(clock).ok_or("There's no break to get out of.")?;
    let rounded = js_round(pause_minutes);
    let mut events = end_events(clock, BreakOutcome::Emergency);
    if !matches!(clock.phase, BreakPhase::OnBreak { .. }) {
        events.push(BreakEvent::End { kind, outcome: BreakOutcome::Emergency, detail: None });
    }
    Ok(Step {
        clock: BreakClock { paused_until_ms: Some(now_ms + rounded * 60_000), ..after_break(clock, kind) },
        events: with_detail(events, &format!("Breaks paused {rounded} min")),
    })
}

pub fn pause_breaks(clock: &BreakClock, minutes: f64, now_ms: i64) -> Step {
    Step {
        clock: BreakClock {
            paused_until_ms: Some(now_ms + js_round(minutes) * 60_000),
            phase: BreakPhase::Working,
            ..clock.clone()
        },
        events: end_events(clock, BreakOutcome::Cancelled),
    }
}

pub fn resume_breaks(clock: &BreakClock) -> BreakClock {
    BreakClock { paused_until_ms: None, ..clock.clone() }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextBreak {
    pub kind: BreakKind,
    pub at_ms: i64,
}

/// When the next break would come if the user kept working without pause.
/// `None` when no break kind is on.
pub fn next_break(clock: &BreakClock, settings: &BreakSettings, now_ms: i64) -> Option<NextBreak> {
    let mut candidates = vec![];
    if settings.long.enabled {
        candidates.push(NextBreak {
            kind: BreakKind::Long,
            at_ms: now_ms + (settings.long.every_minutes * 60_000 - clock.long_active_ms).max(0),
        });
    }
    if settings.eye.enabled {
        candidates.push(NextBreak {
            kind: BreakKind::Eye,
            at_ms: now_ms + (settings.eye.every_minutes * 60_000 - clock.eye_active_ms).max(0),
        });
    }
    // A long break due at the same time as an eye break replaces it.
    candidates.sort_by_key(|c| (c.at_ms, if c.kind == BreakKind::Long { 0 } else { 1 }));
    let first = *candidates.first()?;
    match clock.postponed_until_ms {
        Some(postponed) if postponed > first.at_ms => Some(NextBreak { at_ms: postponed, ..first }),
        _ => Some(first),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::breaks::settings::SkipMode;

    fn settings() -> BreakSettings {
        BreakSettings { enabled: true, ..BreakSettings::default() }
    }

    fn active() -> ActivityInput {
        ActivityInput { idle_seconds: 0.0, locked: false, hold_reason: None, in_hours: true }
    }

    struct Run {
        clock: BreakClock,
        events: Vec<BreakEvent>,
        end_ms: i64,
    }

    fn run(clock: &BreakClock, seconds: i64, input: &ActivityInput, start: i64, config: &BreakSettings) -> Run {
        let mut events = vec![];
        let mut current = clock.clone();
        for s in 0..=seconds {
            let step = tick(&current, config, input, start + s * 1000);
            current = step.clock;
            events.extend(step.events);
        }
        Run { clock: current, events, end_ms: start + seconds * 1000 }
    }

    fn eye_due_and_started() -> i64 {
        20 * 60 + settings().warning_ms(BreakKind::Eye) / 1000
    }

    #[test]
    fn emergency_exit_ends_strict_break_and_pauses() {
        let strict = BreakSettings { skip_mode: SkipMode::Strict, ..settings() };
        let r = run(&BreakClock::default(), eye_due_and_started(), &active(), 0, &strict);
        assert!(matches!(r.clock.phase, BreakPhase::OnBreak { .. }));
        assert!(skip_break(&r.clock, &strict, false).is_err());

        let step = emergency_exit(&r.clock, 30.0, r.end_ms).unwrap();
        assert_eq!(step.clock.phase, BreakPhase::Working);
        assert_eq!(step.clock.eye_active_ms, 0);
        assert_eq!(step.clock.paused_until_ms, Some(r.end_ms + 30 * 60_000));
        assert_eq!(
            step.events,
            vec![BreakEvent::End { kind: BreakKind::Eye, outcome: BreakOutcome::Emergency, detail: Some("Breaks paused 30 min".into()) }]
        );
    }

    #[test]
    fn soft_eye_break_closes_in_one_click_as_skipped() {
        let soft = BreakSettings { skip_mode: SkipMode::Strict, soft_eye: true, ..settings() };
        let r = run(&BreakClock::default(), eye_due_and_started(), &active(), 0, &soft);
        assert!(matches!(r.clock.phase, BreakPhase::OnBreak { kind: BreakKind::Eye, .. }));
        let step = skip_break(&r.clock, &soft, false).unwrap();
        assert_eq!(step.events, vec![BreakEvent::End { kind: BreakKind::Eye, outcome: BreakOutcome::Skipped, detail: None }]);
        assert_eq!(step.clock.eye_active_ms, 0);
    }

    #[test]
    fn soft_eye_leaves_long_breaks_to_the_skip_mode() {
        let soft = BreakSettings { skip_mode: SkipMode::Strict, soft_eye: true, ..settings() };
        let clock = BreakClock { long_active_ms: 60 * 60_000, last_tick_ms: Some(0), ..BreakClock::default() };
        let r = run(&clock, settings().warning_ms(BreakKind::Long) / 1000 + 1, &active(), 1000, &soft);
        assert!(matches!(r.clock.phase, BreakPhase::OnBreak { kind: BreakKind::Long, .. }));
        assert!(skip_break(&r.clock, &soft, false).is_err());
    }

    #[test]
    fn emergency_exit_refuses_without_a_break() {
        assert!(emergency_exit(&BreakClock::default(), 30.0, 0).is_err());
    }

    #[test]
    fn warns_then_starts_eye_break() {
        let r = run(&BreakClock::default(), eye_due_and_started(), &active(), 0, &settings());
        let types: Vec<&str> = r
            .events
            .iter()
            .map(|e| match e {
                BreakEvent::Warn { .. } => "warn",
                BreakEvent::Start { .. } => "start",
                _ => "other",
            })
            .collect();
        assert_eq!(types, vec!["warn", "start"]);
        assert!(matches!(r.clock.phase, BreakPhase::OnBreak { .. }));
    }

    #[test]
    fn ends_break_and_resets_eye_count() {
        let started = run(&BreakClock::default(), 20 * 60 + 10, &active(), 0, &settings());
        let r = run(&started.clock, 25, &active(), started.end_ms + 1000, &settings());
        assert!(r.events.iter().any(|e| matches!(e, BreakEvent::End { outcome: BreakOutcome::Taken, .. })));
        assert_eq!(r.clock.phase, BreakPhase::Working);
        assert!(r.clock.eye_active_ms < 10_000);
    }

    #[test]
    fn time_away_is_a_natural_break() {
        let worked = run(&BreakClock::default(), 10 * 60, &active(), 0, &settings());
        let idle = ActivityInput { idle_seconds: 150.0, ..active() };
        let away = run(&worked.clock, 30, &idle, worked.end_ms + 1000, &settings());
        assert!(away.events.iter().any(|e| matches!(e, BreakEvent::End { outcome: BreakOutcome::Natural, .. })));
        assert_eq!(away.clock.eye_active_ms, 0);
    }

    #[test]
    fn a_short_pause_is_not_a_natural_break() {
        let config = BreakSettings { away_after_seconds: 180, ..settings() };
        let worked = run(&BreakClock::default(), 10 * 60, &active(), 0, &config);
        // Past the 2 min default, short of the 3 min set here.
        let reading = ActivityInput { idle_seconds: 150.0, ..active() };
        let paused = run(&worked.clock, 20, &reading, worked.end_ms + 1000, &config);
        assert!(!paused.events.iter().any(|e| matches!(e, BreakEvent::End { .. })));
        assert!(paused.clock.eye_active_ms >= 10 * 60 * 1000);

        let away = ActivityInput { idle_seconds: 190.0, ..active() };
        let gone = run(&paused.clock, 1, &away, paused.end_ms + 1000, &config);
        assert!(gone.events.iter().any(|e| matches!(e, BreakEvent::End { outcome: BreakOutcome::Natural, .. })));
    }

    #[test]
    fn holds_then_warns_once_over() {
        let held = ActivityInput { hold_reason: Some("Safari is playing video".into()), ..active() };
        let due = run(&BreakClock::default(), 20 * 60, &held, 0, &settings());
        assert!(matches!(due.clock.phase, BreakPhase::Deferred { .. }));
        assert_eq!(due.events.iter().filter(|e| matches!(e, BreakEvent::Hold { .. })).count(), 1);
        let after = run(&due.clock, 1, &active(), due.end_ms + 1000, &settings());
        assert!(matches!(after.events.first(), Some(BreakEvent::Warn { .. })));
    }

    #[test]
    fn prefers_long_when_both_due() {
        let clock = BreakClock { eye_active_ms: 20 * 60_000, long_active_ms: 60 * 60_000, last_tick_ms: Some(0), ..BreakClock::default() };
        let step = tick(&clock, &settings(), &active(), 1000);
        assert_eq!(step.events[0], BreakEvent::Warn { kind: BreakKind::Long, ends_at_ms: 1000 + settings().warning_ms(BreakKind::Long) });
    }

    #[test]
    fn warning_follows_the_setting_and_zero_skips_it() {
        let clock = BreakClock { eye_active_ms: 20 * 60_000, last_tick_ms: Some(0), ..BreakClock::default() };
        let mut config = settings();
        config.warn_seconds.eye = 60;
        let step = tick(&clock, &config, &active(), 1000);
        assert_eq!(step.events, vec![BreakEvent::Warn { kind: BreakKind::Eye, ends_at_ms: 61_000 }]);

        config.warn_seconds.eye = 0;
        let step = tick(&clock, &config, &active(), 1000);
        assert!(!step.events.iter().any(|e| matches!(e, BreakEvent::Warn { .. })));
        assert!(matches!(step.clock.phase, BreakPhase::OnBreak { kind: BreakKind::Eye, .. }));
    }

    #[test]
    fn counts_nothing_while_off() {
        let off = BreakSettings { enabled: false, ..settings() };
        assert_eq!(run(&BreakClock::default(), 60, &active(), 0, &off).clock.eye_active_ms, 0);
    }

    fn warning() -> BreakClock {
        run(&BreakClock::default(), 20 * 60, &active(), 0, &settings()).clock
    }

    #[test]
    fn postpones_within_limit() {
        let w = warning();
        let once = postpone_break(&w, &settings(), 5.0, 0, false).unwrap();
        let twice = postpone_break(&BreakClock { phase: w.phase.clone(), ..once.clock }, &settings(), 5.0, 0, false).unwrap();
        assert!(postpone_break(&BreakClock { phase: w.phase.clone(), ..twice.clock }, &settings(), 5.0, 0, false).is_err());
    }

    #[test]
    fn skips_only_when_mode_allows() {
        let w = warning();
        assert!(skip_break(&w, &settings(), false).is_err());
        let gentle = skip_break(&w, &BreakSettings { skip_mode: SkipMode::Gentle, ..settings() }, false).unwrap();
        assert_eq!(gentle.clock.eye_active_ms, 0);
    }

    #[test]
    fn next_break_after_postpone() {
        let postponed = postpone_break(&warning(), &settings(), 10.0, 1_000_000, false).unwrap();
        assert_eq!(next_break(&postponed.clock, &settings(), 1_000_000).unwrap().at_ms, 1_000_000 + 10 * 60_000);
    }
}
