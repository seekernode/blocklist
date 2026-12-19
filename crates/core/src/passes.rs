//! Time-boxed passes, as values.
//!
//! Every way through the block screen — a pause, a written reason, a negotiated
//! verdict — mints one of these. Nothing needs to wake up when a pass ends:
//! expiry is checked on every match.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ids::new_id;
use crate::json::{num_of, record, str_of};
use crate::time::{start_of_day_ms, Now};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GrantSource {
    Pause,
    Reason,
    Ai,
}

/// `global` is a blanket pause, `list` lifts one list (target is its id), and
/// the others match a host or a bundle id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GrantKind {
    Site,
    App,
    Global,
    List,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub id: String,
    pub kind: GrantKind,
    /// Hostname for sites, bundle id for apps, list id for a list, empty for a global pause.
    pub target: String,
    /// Human-readable name, kept so history stays readable.
    pub label: String,
    /// The list whose budget this pass drew on; empty for a global pause.
    pub list_id: String,
    /// Unlocked alongside another pass by the same verdict. Runs concurrently, so
    /// it counts as a pass for its own target but not again against the list's
    /// daily minutes.
    pub companion: bool,
    pub source: GrantSource,
    pub reason: String,
    /// What the negotiator replied, when there was one.
    pub verdict: String,
    pub minutes: f64,
    pub started_at: i64,
    pub expires_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewGrant {
    pub kind: GrantKind,
    pub target: String,
    pub label: String,
    pub source: GrantSource,
    pub reason: String,
    pub verdict: String,
    pub minutes: f64,
    #[serde(default)]
    pub list_id: Option<String>,
    #[serde(default)]
    pub companion: Option<bool>,
}

/// How long ended passes are kept, for history and today's usage.
pub const HISTORY_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// How many passes the history screen shows.
pub const HISTORY_LIMIT: usize = 200;
const MINUTE_MS: f64 = 60_000.0;

/// Targets are compared exactly, so they are stored in one canonical form.
/// Bundle ids are mixed case in the wild (`com.hnc.Discord`) while rules are
/// lowercased, which once meant an app pass never matched itself.
pub fn normalize_target(value: &str) -> String {
    let lower = value.trim().to_lowercase();
    lower.strip_suffix('.').unwrap_or(&lower).to_string()
}

/// List ids are compared as written; hosts and bundle ids canonically.
fn stored_target(kind: GrantKind, target: &str) -> String {
    match kind {
        GrantKind::Global => String::new(),
        GrantKind::List => target.to_string(),
        GrantKind::Site | GrantKind::App => normalize_target(target),
    }
}

/// Reads whatever is on disk, dropping anything unusable or older than the history window.
pub fn sanitize_grants(value: &Value, now_ms: i64) -> Vec<Grant> {
    let Some(entries) = value.as_array() else { return vec![] };
    let cutoff = now_ms - HISTORY_MS;
    entries
        .iter()
        .filter_map(|entry| {
            let map = record(entry)?;
            let started_at = num_of(map, "startedAt").map(|n| n as i64).unwrap_or(0);
            if started_at < cutoff {
                return None;
            }
            // Records written before apps existed stored a bare `host`.
            let legacy_host = str_of(map, "host");
            let kind = match str_of(map, "kind") {
                Some("site") => GrantKind::Site,
                Some("app") => GrantKind::App,
                Some("global") => GrantKind::Global,
                Some("list") => GrantKind::List,
                _ if legacy_host == Some("*") => GrantKind::Global,
                _ => GrantKind::Site,
            };
            let target = match (str_of(map, "target"), legacy_host) {
                (Some(t), _) => t.to_string(),
                (None, Some(h)) if h != "*" => h.to_string(),
                _ => String::new(),
            };
            let source = match str_of(map, "source") {
                Some("reason") => GrantSource::Reason,
                Some("ai") => GrantSource::Ai,
                _ => GrantSource::Pause,
            };
            Some(Grant {
                id: str_of(map, "id").filter(|s| !s.is_empty()).map(str::to_string).unwrap_or_else(new_id),
                kind,
                target: stored_target(kind, &target),
                label: str_of(map, "label").filter(|s| !s.is_empty()).map(str::to_string).unwrap_or(target),
                list_id: str_of(map, "listId").unwrap_or("").to_string(),
                companion: map.get("companion") == Some(&Value::Bool(true)),
                source,
                reason: str_of(map, "reason").unwrap_or("").to_string(),
                verdict: str_of(map, "verdict").unwrap_or("").to_string(),
                minutes: num_of(map, "minutes").unwrap_or(0.0),
                started_at,
                expires_at: num_of(map, "expiresAt").map(|n| n as i64).unwrap_or(0),
            })
        })
        .collect()
}

pub fn new_grant(input: &NewGrant, now_ms: i64) -> Grant {
    Grant {
        id: new_id(),
        kind: input.kind,
        target: stored_target(input.kind, &input.target),
        label: input.label.clone(),
        list_id: input.list_id.clone().unwrap_or_default(),
        companion: input.companion.unwrap_or(false),
        source: input.source,
        reason: input.reason.clone(),
        verdict: input.verdict.clone(),
        minutes: input.minutes,
        started_at: now_ms,
        expires_at: now_ms + (input.minutes * MINUTE_MS) as i64,
    }
}

/// Appends a pass and drops anything past the history window.
pub fn append_grant(grants: &[Grant], grant: Grant, now_ms: i64) -> Vec<Grant> {
    let cutoff = now_ms - HISTORY_MS;
    let mut out: Vec<Grant> = grants.iter().filter(|g| g.started_at >= cutoff).cloned().collect();
    out.push(grant);
    out
}

/// Ends matching live passes now, keeping them in history.
pub fn end_grants(grants: &[Grant], now_ms: i64, which: impl Fn(&Grant) -> bool) -> Vec<Grant> {
    grants
        .iter()
        .map(|g| if which(g) && g.expires_at > now_ms { Grant { expires_at: now_ms, ..g.clone() } } else { g.clone() })
        .collect()
}

pub fn active_grants(grants: &[Grant], now_ms: i64) -> Vec<Grant> {
    grants.iter().filter(|g| g.expires_at > now_ms).cloned().collect()
}

fn covers(grant: &Grant, kind: GrantKind, target: &str) -> bool {
    if grant.kind == GrantKind::Global {
        return true;
    }
    if grant.kind != kind {
        return false;
    }
    let stored = normalize_target(&grant.target);
    if kind == GrantKind::Site {
        return target == stored || target.ends_with(&format!(".{stored}"));
    }
    target == stored
}

/// A global pause covers everything; a site pass covers its subdomains too.
pub fn has_active_grant(grants: &[Grant], kind: GrantKind, target: &str, now_ms: i64) -> bool {
    let needle = normalize_target(target);
    grants.iter().any(|g| g.expires_at > now_ms && covers(g, kind, &needle))
}

/// A list pass lifts its own list only; another list blocking the same thing still blocks.
pub fn has_list_pass(grants: &[Grant], list_id: &str, now_ms: i64) -> bool {
    grants.iter().any(|g| g.kind == GrantKind::List && g.expires_at > now_ms && g.target == list_id)
}

pub fn active_global_pause(grants: &[Grant], now_ms: i64) -> Option<&Grant> {
    grants.iter().find(|g| g.kind == GrantKind::Global && g.expires_at > now_ms)
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageToday {
    /// Passes granted for this target today.
    pub passes: i64,
    /// Minutes granted for this target today.
    pub minutes: f64,
    /// Minutes this list has handed out today, companions counted once.
    pub list_minutes: f64,
}

pub fn usage_today(grants: &[Grant], kind: GrantKind, target: &str, list_id: Option<&str>, now: &Now) -> UsageToday {
    let since = start_of_day_ms(now);
    let needle = normalize_target(target);
    let mut usage = UsageToday::default();
    for g in grants {
        if g.started_at < since {
            continue;
        }
        if list_id == Some(g.list_id.as_str()) && !g.companion {
            usage.list_minutes += g.minutes;
        }
        if g.kind != GrantKind::Global && covers(g, kind, &needle) {
            usage.passes += 1;
            usage.minutes += g.minutes;
        }
    }
    usage
}

/// Newest first.
pub fn grant_history(grants: &[Grant], limit: usize) -> Vec<Grant> {
    let mut out = grants.to_vec();
    out.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    out.truncate(limit);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::{local, ms};

    fn at(hour: u32) -> i64 {
        ms(&local(2026, 9, 23, hour, 0))
    }

    fn pass(target: &str, minutes: f64, companion: bool, started: i64) -> Grant {
        new_grant(
            &NewGrant {
                kind: GrantKind::Site,
                target: target.into(),
                label: "".into(),
                source: GrantSource::Ai,
                reason: "".into(),
                verdict: "".into(),
                minutes,
                list_id: Some("l".into()),
                companion: Some(companion),
            },
            started,
        )
    }

    #[test]
    fn usage_counts_target_and_list_minutes() {
        let now = local(2026, 9, 23, 15, 0);
        let grants = vec![pass("x.com", 10.0, false, at(9)), pass("y.com", 20.0, false, at(10)), pass("x.com", 10.0, false, at(9) - 86_400_000)];
        assert_eq!(
            usage_today(&grants, GrantKind::Site, "x.com", Some("l"), &now),
            UsageToday { passes: 1, minutes: 10.0, list_minutes: 30.0 }
        );
    }

    #[test]
    fn companions_not_charged_twice() {
        let now = local(2026, 9, 23, 15, 0);
        let grants = vec![pass("x.com", 10.0, false, at(9)), pass("y.com", 10.0, true, at(9))];
        assert_eq!(usage_today(&grants, GrantKind::Site, "x.com", Some("l"), &now).list_minutes, 10.0);
    }

    #[test]
    fn site_pass_covers_subdomains() {
        let now = local(2026, 9, 23, 15, 0);
        assert_eq!(usage_today(&[pass("x.com", 10.0, false, at(9))], GrantKind::Site, "m.x.com", None, &now).passes, 1);
    }

    #[test]
    fn end_grants_keeps_history() {
        let live = pass("x.com", 60.0, false, at(14));
        let ended = end_grants(&[live.clone()], at(15), |_| true);
        assert_eq!(ended[0].expires_at, at(15));
        assert_eq!(ended[0].id, live.id);
    }

    #[test]
    fn sanitize_reads_legacy_hosts() {
        let now = at(15);
        let raw = serde_json::json!([
            { "host": "*", "startedAt": now - 1000, "expiresAt": now + 1000, "minutes": 5 },
            { "host": "Example.com.", "startedAt": now - 1000, "expiresAt": now + 1000 },
            { "kind": "app", "target": "com.A.B", "startedAt": now - HISTORY_MS - 1 },
            "junk"
        ]);
        let grants = sanitize_grants(&raw, now);
        assert_eq!(grants.len(), 2);
        assert_eq!(grants[0].kind, GrantKind::Global);
        assert_eq!(grants[0].target, "");
        assert_eq!(grants[1].target, "example.com");
        assert_eq!(grants[1].label, "Example.com.");
        assert_eq!(grants[1].source, GrantSource::Pause);
    }
}
