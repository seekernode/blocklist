//! The moment, as the rules see it. The app passes `Now` in; nothing in core
//! reads the clock. Schedules and "today" are local wall-clock time, so the
//! offset travels with the instant.

use chrono::{DateTime, Datelike, FixedOffset, TimeZone, Timelike};

pub type Now = DateTime<FixedOffset>;

pub fn ms(now: &Now) -> i64 {
    now.timestamp_millis()
}

/// 0 = Sunday … 6 = Saturday, like JavaScript's `getDay`.
pub fn weekday(now: &Now) -> u8 {
    now.weekday().num_days_from_sunday() as u8
}

pub fn minute_of_day(now: &Now) -> u32 {
    now.hour() * 60 + now.minute()
}

/// Local midnight of `now`'s day, in epoch milliseconds.
pub fn start_of_day_ms(now: &Now) -> i64 {
    let midnight = now.date_naive().and_hms_opt(0, 0, 0).expect("midnight exists");
    now.offset()
        .from_local_datetime(&midnight)
        .single()
        .map(|t| t.timestamp_millis())
        .unwrap_or_else(|| ms(now))
}

/// `ms` as a moment in `now`'s offset.
pub fn at_ms(now: &Now, at: i64) -> Now {
    now.offset()
        .timestamp_millis_opt(at)
        .single()
        .unwrap_or(*now)
}

/// "09:05" in local time, for summaries the agent reads.
pub fn clock_text(now: &Now, at: i64) -> String {
    at_ms(now, at).format("%H:%M").to_string()
}

/// "Sunday 4:05 PM", the way the AI check is told the time.
pub fn local_time_text(now: &Now) -> String {
    now.format("%A %-I:%M %p").to_string()
}

#[cfg(test)]
pub fn local(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> Now {
    FixedOffset::east_opt(0)
        .unwrap()
        .with_ymd_and_hms(y, mo, d, h, mi, 0)
        .unwrap()
}
