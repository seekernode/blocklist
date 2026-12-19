//! A heads-up before a scheduled list starts blocking, so there's time to wrap
//! up first. The app asks every tick which starts are near and shows each one
//! once.

use serde::{Deserialize, Serialize};

use crate::model::BlocklistConfig;
use crate::schedule::{is_schedule_active, Schedule};
use crate::time::{at_ms, Now};

pub const DEFAULT_HEADS_UP_MINUTES: i64 = 5;
/// 0 turns the heads-up off.
pub const HEADS_UP_RANGE: (i64, i64) = (0, 60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpcomingBlock {
    pub list_id: String,
    pub name: String,
    pub starts_at_ms: i64,
}

/// When `schedule` next turns on, if that's within `within_minutes` of `now`.
/// `None` while it's already on. Windows are set in whole minutes, so checking
/// each minute boundary finds the exact start.
pub fn next_start_ms(schedule: &Schedule, now: &Now, within_minutes: i64) -> Option<i64> {
    if within_minutes <= 0 || is_schedule_active(schedule, now) {
        return None;
    }
    let now_ms = now.timestamp_millis();
    let first = now_ms - now_ms.rem_euclid(60_000) + 60_000;
    (0..within_minutes)
        .map(|i| first + i * 60_000)
        .take_while(|at| *at <= now_ms + within_minutes * 60_000)
        .find(|at| is_schedule_active(schedule, &at_ms(now, *at)))
}

/// Lists that start blocking within the heads-up time, soonest first. Nothing
/// while blocking is off; lists with no rules would block nothing, so they're left out.
pub fn upcoming_blocks(config: &BlocklistConfig, now: &Now) -> Vec<UpcomingBlock> {
    let lead = config.policy.heads_up_minutes;
    if !config.enabled || lead <= 0 {
        return vec![];
    }
    let mut upcoming: Vec<UpcomingBlock> = config
        .lists
        .iter()
        .filter(|list| list.enabled && !list.rules.is_empty())
        .filter_map(|list| {
            let starts_at_ms = next_start_ms(&list.schedule, now, lead)?;
            Some(UpcomingBlock { list_id: list.id.clone(), name: list.name.clone(), starts_at_ms })
        })
        .collect();
    upcoming.sort_by_key(|u| u.starts_at_ms);
    upcoming
}

/// Which starts have had their heads-up, so each shows once.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HeadsUpTracker {
    shown: Vec<(String, i64)>,
}

impl HeadsUpTracker {
    /// The upcoming starts not shown yet, marked as shown. Starts already
    /// passed are forgotten, so next week's start gets its own heads-up.
    pub fn take_new(&mut self, upcoming: &[UpcomingBlock], now_ms: i64) -> Vec<UpcomingBlock> {
        self.shown.retain(|(_, at)| *at > now_ms);
        let fresh: Vec<UpcomingBlock> = upcoming
            .iter()
            .filter(|u| !self.shown.iter().any(|(id, at)| *id == u.list_id && *at == u.starts_at_ms))
            .cloned()
            .collect();
        self.shown.extend(fresh.iter().map(|u| (u.list_id.clone(), u.starts_at_ms)));
        fresh
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{create_default_config, BlockList};
    use crate::schedule::{ScheduleMode, ScheduleWindow};
    use crate::time::local;

    // 2026-01-05 is a Monday.
    fn weekdays_from(start: &str, end: &str) -> Schedule {
        Schedule {
            mode: ScheduleMode::During,
            windows: vec![ScheduleWindow { id: "w".into(), days: vec![1, 2, 3, 4, 5], start: start.into(), end: end.into() }],
        }
    }

    fn config_with(schedule: Schedule) -> (BlocklistConfig, BlockList) {
        let mut config = create_default_config();
        config.enabled = true;
        config.lists[0].schedule = schedule;
        let list = config.lists[0].clone();
        (config, list)
    }

    #[test]
    fn warns_within_the_lead_and_not_before() {
        let (config, list) = config_with(weekdays_from("09:00", "17:00"));
        let start = local(2026, 1, 5, 9, 0).timestamp_millis();

        assert!(upcoming_blocks(&config, &local(2026, 1, 5, 8, 54)).is_empty());
        let near = upcoming_blocks(&config, &local(2026, 1, 5, 8, 55));
        assert_eq!(near, vec![UpcomingBlock { list_id: list.id, name: list.name, starts_at_ms: start }]);
        assert!(upcoming_blocks(&config, &local(2026, 1, 5, 9, 0)).is_empty(), "already blocking");
        assert!(upcoming_blocks(&config, &local(2026, 1, 3, 8, 58)).is_empty(), "Saturday");
    }

    #[test]
    fn finds_the_start_of_an_outside_schedule_and_across_midnight() {
        let outside = Schedule { mode: ScheduleMode::Outside, ..weekdays_from("09:00", "17:00") };
        let at = next_start_ms(&outside, &local(2026, 1, 5, 16, 57), 5);
        assert_eq!(at, Some(local(2026, 1, 5, 17, 0).timestamp_millis()));

        let night = weekdays_from("00:02", "06:00");
        let at = next_start_ms(&night, &local(2026, 1, 4, 23, 59), 5);
        assert_eq!(at, Some(local(2026, 1, 5, 0, 2).timestamp_millis()));
    }

    #[test]
    fn nothing_when_off_unscheduled_or_empty() {
        let (mut config, _) = config_with(weekdays_from("09:00", "17:00"));
        let soon = local(2026, 1, 5, 8, 58);

        config.policy.heads_up_minutes = 0;
        assert!(upcoming_blocks(&config, &soon).is_empty());
        config.policy.heads_up_minutes = 5;

        config.enabled = false;
        assert!(upcoming_blocks(&config, &soon).is_empty());
        config.enabled = true;

        config.lists[0].rules.clear();
        assert!(upcoming_blocks(&config, &soon).is_empty());

        let (always, _) = config_with(Schedule::default());
        assert!(upcoming_blocks(&always, &soon).is_empty());
    }

    #[test]
    fn a_longer_lead_warns_earlier() {
        let (mut config, _) = config_with(weekdays_from("09:00", "17:00"));
        config.policy.heads_up_minutes = 15;
        assert_eq!(upcoming_blocks(&config, &local(2026, 1, 5, 8, 45)).len(), 1);
        assert!(upcoming_blocks(&config, &local(2026, 1, 5, 8, 44)).is_empty());
    }

    #[test]
    fn each_start_shows_once() {
        let (config, _) = config_with(weekdays_from("09:00", "17:00"));
        let mut tracker = HeadsUpTracker::default();
        let first = local(2026, 1, 5, 8, 55);
        assert_eq!(tracker.take_new(&upcoming_blocks(&config, &first), first.timestamp_millis()).len(), 1);
        let later = local(2026, 1, 5, 8, 57);
        assert!(tracker.take_new(&upcoming_blocks(&config, &later), later.timestamp_millis()).is_empty());

        let tuesday = local(2026, 1, 6, 8, 56);
        assert_eq!(tracker.take_new(&upcoming_blocks(&config, &tuesday), tuesday.timestamp_millis()).len(), 1);
    }
}
