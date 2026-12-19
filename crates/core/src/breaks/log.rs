//! What happened to each break, for the Breaks screen's "Today" and the agent.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::settings::BreakKind;
use crate::json::{num_of, record, str_of};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BreakOutcome {
    Taken,
    Skipped,
    Postponed,
    Natural,
    Emergency,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakRecord {
    pub at_ms: i64,
    pub kind: BreakKind,
    /// Never `Cancelled`.
    pub outcome: BreakOutcome,
    /// "10 min" for a postpone, the reason for a held or negotiated one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

pub const BREAK_LOG_LIMIT: usize = 500;

pub fn sanitize_break_log(value: &Value) -> Vec<BreakRecord> {
    let Some(entries) = value.as_array() else { return vec![] };
    let records: Vec<BreakRecord> = entries
        .iter()
        .filter_map(|entry| {
            let map = record(entry)?;
            let at_ms = num_of(map, "atMs")? as i64;
            let kind = BreakKind::parse(str_of(map, "kind")?)?;
            let outcome = match str_of(map, "outcome")? {
                "taken" => BreakOutcome::Taken,
                "skipped" => BreakOutcome::Skipped,
                "postponed" => BreakOutcome::Postponed,
                "natural" => BreakOutcome::Natural,
                "emergency" => BreakOutcome::Emergency,
                _ => return None,
            };
            Some(BreakRecord { at_ms, kind, outcome, detail: str_of(map, "detail").map(str::to_string) })
        })
        .collect();
    let skip = records.len().saturating_sub(BREAK_LOG_LIMIT);
    records.into_iter().skip(skip).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct BreakDay {
    pub taken: i64,
    pub natural: i64,
    pub skipped: i64,
    pub postponed: i64,
    pub emergency: i64,
}

pub fn summarize_day(records: &[BreakRecord], since_ms: i64) -> BreakDay {
    let mut day = BreakDay::default();
    for r in records.iter().filter(|r| r.at_ms >= since_ms) {
        match r.outcome {
            BreakOutcome::Taken => day.taken += 1,
            BreakOutcome::Natural => day.natural += 1,
            BreakOutcome::Skipped => day.skipped += 1,
            BreakOutcome::Postponed => day.postponed += 1,
            BreakOutcome::Emergency => day.emergency += 1,
            BreakOutcome::Cancelled => {}
        }
    }
    day
}

/// Appends a record, keeping the newest `BREAK_LOG_LIMIT`.
pub fn append_break_record(log: &[BreakRecord], record: BreakRecord) -> Vec<BreakRecord> {
    let mut out = log.to_vec();
    out.push(record);
    let skip = out.len().saturating_sub(BREAK_LOG_LIMIT);
    out.into_iter().skip(skip).collect()
}
