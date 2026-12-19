//! The break service's state and decisions, without the timers, windows or
//! notifications: the clock, the settings, the log, and what each tick or
//! command does to them. The app steps it once a second and acts on the events
//! (heads-up on `Warn`, break screen on `Start`, close on `End`), saving
//! `breaks.json` whenever `dirty` is set.

use super::edit::{apply_break_edit, describe_break_edit, BreakEdit};
use super::engine::{
    emergency_exit, pause_breaks, pending_kind, postpone_break, resume_breaks, skip_break, take_break_now, tick, ActivityInput,
    BreakClock, BreakEvent, BreakPhase, Step,
};
use super::log::{append_break_record, BreakOutcome, BreakRecord};
use super::settings::BreakSettings;
use super::view::{build_breaks_view, BreaksView};
use crate::json::js_round;
use crate::time::{at_ms, Now};

/// The countdowns drift as active time stalls; refresh the screens this often anyway.
pub const REFRESH_MS: i64 = 15_000;

#[derive(Debug, Clone, Default)]
pub struct BreakRuntime {
    pub clock: BreakClock,
    pub settings: BreakSettings,
    pub log: Vec<BreakRecord>,
    /// Settings or log changed since the last save.
    pub dirty: bool,
    last_broadcast_ms: i64,
}

/// What one tick or action did.
#[derive(Debug, Clone, Default)]
pub struct BreakUpdate {
    pub events: Vec<BreakEvent>,
    /// Push a fresh `breaks:updated` to the screens and the tray.
    pub broadcast: bool,
}

#[derive(Debug, Clone)]
pub struct BreakChange {
    pub changed: bool,
    pub summary: String,
    pub update: BreakUpdate,
}

impl BreakRuntime {
    pub fn new(settings: BreakSettings, log: Vec<BreakRecord>) -> Self {
        BreakRuntime { settings, log, ..Default::default() }
    }

    pub fn view(&self, now: &Now) -> BreaksView {
        build_breaks_view(&self.settings, &self.clock, &self.log, now)
    }

    fn apply(&mut self, step: Step, now_ms: i64) -> BreakUpdate {
        let before = std::mem::replace(&mut self.clock, step.clock);
        for event in &step.events {
            if let BreakEvent::End { kind, outcome, detail } = event {
                if *outcome != BreakOutcome::Cancelled {
                    self.log = append_break_record(&self.log, BreakRecord { at_ms: now_ms, kind: *kind, outcome: *outcome, detail: detail.clone() });
                    self.dirty = true;
                }
            }
        }
        let changed = !step.events.is_empty()
            || std::mem::discriminant(&before.phase) != std::mem::discriminant(&self.clock.phase)
            || before.paused_until_ms != self.clock.paused_until_ms;
        let broadcast = changed || now_ms - self.last_broadcast_ms >= REFRESH_MS;
        if broadcast {
            self.last_broadcast_ms = now_ms;
        }
        BreakUpdate { events: step.events, broadcast }
    }

    /// One second of the clock. `input.in_hours` comes from the break schedule.
    pub fn step(&mut self, input: &ActivityInput, now_ms: i64) -> BreakUpdate {
        let step = tick(&self.clock, &self.settings, input, now_ms);
        self.apply(step, now_ms)
    }

    /// A `changeBreaks` command, already validated. Errors with a reason fit for the user.
    pub fn apply_command(&mut self, edit: &BreakEdit, now: &Now) -> Result<BreakChange, String> {
        let now_ms = now.timestamp_millis();
        let summary = describe_break_edit(edit);
        if edit.is_settings_edit() {
            let after = apply_break_edit(&self.settings, edit);
            if after == self.settings {
                return Ok(BreakChange { changed: false, summary, update: BreakUpdate::default() });
            }
            self.settings = after;
            self.dirty = true;
            // Turning breaks off mid-break ends it; the next tick does the rest.
            let mut update = if !self.settings.enabled {
                let events = match self.clock.phase {
                    BreakPhase::OnBreak { kind, .. } => vec![BreakEvent::End { kind, outcome: BreakOutcome::Cancelled, detail: None }],
                    BreakPhase::Warning { .. } => vec![BreakEvent::CancelWarning],
                    _ => vec![],
                };
                self.apply(Step { clock: BreakClock { phase: BreakPhase::Working, ..self.clock.clone() }, events }, now_ms)
            } else {
                BreakUpdate::default()
            };
            update.broadcast = true;
            return Ok(BreakChange { changed: true, summary, update });
        }

        let step = match edit {
            BreakEdit::TakeBreakNow { kind } => {
                if !self.settings.enabled {
                    return Err("Breaks are off. Turn them on first.".into());
                }
                take_break_now(&self.clock, &self.settings, *kind, now_ms)
            }
            BreakEdit::PostponeBreak { minutes } => postpone_break(&self.clock, &self.settings, *minutes, now_ms, false)?,
            BreakEdit::SkipBreak => skip_break(&self.clock, &self.settings, false)?,
            BreakEdit::EmergencyExit { .. } => {
                // The sentence was checked with the command; the daily limit is checked here.
                if self.settings.emergency.per_day <= 0 {
                    return Err("Emergency exits are off.".into());
                }
                if self.view(&at_ms(now, now_ms)).emergency_left <= 0 {
                    return Err("No emergency exits left today.".into());
                }
                emergency_exit(&self.clock, self.settings.emergency.pause_minutes as f64, now_ms)?
            }
            BreakEdit::PauseBreaks { minutes } => pause_breaks(&self.clock, *minutes, now_ms),
            BreakEdit::ResumeBreaks => {
                if self.clock.paused_until_ms.is_none() {
                    return Ok(BreakChange { changed: false, summary, update: BreakUpdate::default() });
                }
                self.clock = resume_breaks(&self.clock);
                self.last_broadcast_ms = now_ms;
                return Ok(BreakChange { changed: true, summary, update: BreakUpdate { events: vec![], broadcast: true } });
            }
            _ => unreachable!("settings edits handled above"),
        };
        let update = self.apply(step, now_ms);
        Ok(BreakChange { changed: true, summary, update })
    }

    /// The break screen's own buttons (not logged as commands).
    pub fn postpone(&mut self, minutes: f64, now_ms: i64) -> Result<(String, BreakUpdate), String> {
        let step = postpone_break(&self.clock, &self.settings, minutes, now_ms, false)?;
        Ok((format!("Postponed {} minutes.", js_round(minutes)), self.apply(step, now_ms)))
    }

    pub fn skip(&mut self, now_ms: i64) -> Result<(String, BreakUpdate), String> {
        let step = skip_break(&self.clock, &self.settings, false)?;
        Ok(("Skipped this break.".into(), self.apply(step, now_ms)))
    }

    /// What the break negotiator granted: a skip, or a postpone that doesn't
    /// spend one of the mode's own. Refused when the break ended meanwhile.
    pub fn apply_negotiated(&mut self, expected: super::settings::BreakKind, skip: bool, minutes: f64, now_ms: i64) -> Result<BreakUpdate, String> {
        if pending_kind(&self.clock) != Some(expected) {
            return Err("That break is already over.".into());
        }
        let step = if skip {
            skip_break(&self.clock, &self.settings, true)?
        } else {
            postpone_break(&self.clock, &self.settings, minutes, now_ms, true)?
        };
        Ok(self.apply(step, now_ms))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::breaks::settings::{BreakKind, SkipMode};
    use crate::time::local;

    fn active() -> ActivityInput {
        ActivityInput { idle_seconds: 0.0, locked: false, hold_reason: None, in_hours: true }
    }

    #[test]
    fn logs_ended_breaks_and_refuses_take_when_off() {
        let now = local(2026, 9, 23, 10, 0);
        let mut rt = BreakRuntime::new(BreakSettings::default(), vec![]);
        assert!(rt.apply_command(&BreakEdit::TakeBreakNow { kind: BreakKind::Eye }, &now).is_err());

        rt.apply_command(&BreakEdit::SetBreaksEnabled { enabled: true }, &now).unwrap();
        rt.apply_command(&BreakEdit::SetSkipMode { mode: SkipMode::Gentle }, &now).unwrap();
        let change = rt.apply_command(&BreakEdit::TakeBreakNow { kind: BreakKind::Eye }, &now).unwrap();
        assert!(matches!(change.update.events[0], BreakEvent::Start { .. }));
        rt.dirty = false;
        rt.apply_command(&BreakEdit::SkipBreak, &now).unwrap();
        assert_eq!(rt.log.len(), 1);
        assert_eq!(rt.log[0].outcome, BreakOutcome::Skipped);
        assert!(rt.dirty);
    }

    #[test]
    fn turning_off_mid_break_cancels_without_logging() {
        let now = local(2026, 9, 23, 10, 0);
        let mut rt = BreakRuntime::new(BreakSettings { enabled: true, ..Default::default() }, vec![]);
        rt.apply_command(&BreakEdit::TakeBreakNow { kind: BreakKind::Long }, &now).unwrap();
        let change = rt.apply_command(&BreakEdit::SetBreaksEnabled { enabled: false }, &now).unwrap();
        assert!(matches!(change.update.events[0], BreakEvent::End { outcome: BreakOutcome::Cancelled, .. }));
        assert!(rt.log.is_empty());
        assert_eq!(rt.clock.phase, BreakPhase::Working);
        let _ = rt.step(&active(), now.timestamp_millis() + 1000);
    }

    #[test]
    fn away_after_change_applies_on_the_next_tick() {
        let now = local(2026, 9, 23, 10, 0);
        let start = now.timestamp_millis();
        let mut rt = BreakRuntime::new(BreakSettings { enabled: true, ..Default::default() }, vec![]);
        for s in 0..60 {
            rt.step(&active(), start + s * 1000);
        }
        let quiet = ActivityInput { idle_seconds: 150.0, ..active() };

        rt.apply_command(&BreakEdit::SetAwayAfter { seconds: 300.0 }, &now).unwrap();
        let update = rt.step(&quiet, start + 60_000);
        assert!(update.events.is_empty());
        assert_eq!(rt.clock.away_since_ms, None);

        rt.apply_command(&BreakEdit::SetAwayAfter { seconds: 90.0 }, &now).unwrap();
        let update = rt.step(&quiet, start + 61_000);
        assert!(matches!(update.events[..], [BreakEvent::End { outcome: BreakOutcome::Natural, .. }]));
    }

    #[test]
    fn a_longer_eye_break_lifts_the_away_threshold() {
        let now = local(2026, 9, 23, 10, 0);
        let mut rt = BreakRuntime::new(BreakSettings::default(), vec![]);
        rt.apply_command(&BreakEdit::SetAwayAfter { seconds: 10.0 }, &now).unwrap();
        assert_eq!(rt.settings.away_after_seconds, 60);
        let longer = BreakEdit::SetBreakTiming {
            kind: BreakKind::Eye,
            enabled: None,
            every_minutes: None,
            duration_seconds: Some(60.0),
        };
        rt.apply_command(&longer, &now).unwrap();
        assert_eq!(rt.settings.away_after_seconds, 90);
    }
}
