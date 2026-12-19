//! Weekly schedules.
//!
//! A schedule decides whether a list is enforced right now. Windows are stored
//! in local wall-clock time because that is what the user set them in — a 9am
//! window should stay 9am after a timezone change.

use serde::{Deserialize, Serialize};

use crate::time::{minute_of_day, weekday, Now};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScheduleMode {
    Always,
    During,
    Outside,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduleWindow {
    pub id: String,
    /// 0 = Sunday … 6 = Saturday.
    pub days: Vec<i64>,
    /// 24-hour `HH:MM`.
    pub start: String,
    /// 24-hour `HH:MM`. An end at or before the start runs overnight.
    pub end: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Schedule {
    pub mode: ScheduleMode,
    pub windows: Vec<ScheduleWindow>,
}

impl Default for Schedule {
    fn default() -> Self {
        Schedule { mode: ScheduleMode::Always, windows: vec![] }
    }
}

pub fn parse_time_of_day(time: &str) -> Option<u32> {
    let (h, m) = time.trim().split_once(':')?;
    if h.is_empty() || h.len() > 2 || m.len() != 2 {
        return None;
    }
    if !h.bytes().all(|b| b.is_ascii_digit()) || !m.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let hours: u32 = h.parse().ok()?;
    let minutes: u32 = m.parse().ok()?;
    if hours > 23 || minutes > 59 {
        return None;
    }
    Some(hours * 60 + minutes)
}

fn is_in_window(window: &ScheduleWindow, now: &Now) -> bool {
    let (Some(start), Some(end)) = (parse_time_of_day(&window.start), parse_time_of_day(&window.end))
    else {
        return false;
    };
    if window.days.is_empty() || start == end {
        return false;
    }
    let day = weekday(now) as i64;
    let minutes = minute_of_day(now);

    if start < end {
        return window.days.contains(&day) && minutes >= start && minutes < end;
    }
    // Overnight: the window belongs to the day it started on, so the tail after
    // midnight has to be credited to yesterday.
    if window.days.contains(&day) && minutes >= start {
        return true;
    }
    let previous = (day + 6) % 7;
    window.days.contains(&previous) && minutes < end
}

pub fn is_in_any_window(windows: &[ScheduleWindow], now: &Now) -> bool {
    windows.iter().any(|w| is_in_window(w, now))
}

pub fn is_schedule_active(schedule: &Schedule, now: &Now) -> bool {
    match schedule.mode {
        ScheduleMode::Always => true,
        ScheduleMode::During => is_in_any_window(&schedule.windows, now),
        ScheduleMode::Outside => !is_in_any_window(&schedule.windows, now),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::local;

    fn window(days: &[i64], start: &str, end: &str) -> ScheduleWindow {
        ScheduleWindow { id: "w".into(), days: days.to_vec(), start: start.into(), end: end.into() }
    }

    #[test]
    fn parses_times() {
        assert_eq!(parse_time_of_day("09:30"), Some(570));
        assert_eq!(parse_time_of_day("9:05"), Some(545));
        assert_eq!(parse_time_of_day("24:00"), None);
        assert_eq!(parse_time_of_day("9:5"), None);
    }

    #[test]
    fn overnight_tail_belongs_to_the_previous_day() {
        // 2026-01-05 is a Monday.
        let w = window(&[0], "22:00", "07:00");
        assert!(is_in_any_window(&[w.clone()], &local(2026, 1, 5, 6, 0)));
        assert!(!is_in_any_window(&[w.clone()], &local(2026, 1, 5, 23, 0)));
        assert!(is_in_any_window(&[w], &local(2026, 1, 4, 23, 0)));
    }

    #[test]
    fn modes() {
        let s = Schedule { mode: ScheduleMode::Outside, windows: vec![window(&[1], "09:00", "17:00")] };
        assert!(!is_schedule_active(&s, &local(2026, 1, 5, 10, 0)));
        assert!(is_schedule_active(&s, &local(2026, 1, 5, 18, 0)));
    }
}
