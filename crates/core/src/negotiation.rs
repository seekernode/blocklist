//! The hard rules around the way through, and reading the negotiator's verdict.
//!
//! The gate runs before the model (is this list open at all, is the reason
//! worth sending, is there anything left in today's budget?) and after it
//! (clamp what the model proposed to the ceiling; hand out the fallback pass
//! when there was no usable verdict). A limit the user set therefore cannot be
//! argued past, and an unreachable model degrades to the plain written-reason
//! pass instead of a wall. Limits are the list's effective ones; 0 means "no
//! limit", which is what lets a verdict hand out hours.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::json::{js_round, slice_chars};
use crate::model::{EffectiveLimits, InterventionMode, InterventionPolicy, NO_LIMIT};
use crate::passes::UsageToday;
use crate::schedule::is_in_any_window;
use crate::summaries::describe_minutes;
use crate::time::Now;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NegotiationOutcome {
    Granted {
        minutes: i64,
        message: String,
        /// A written-reason pass, or the fallback when the model was unavailable.
        fallback: bool,
    },
    Denied { message: String },
}

pub struct GateContext<'a> {
    pub mode: InterventionMode,
    pub list_name: &'a str,
    pub policy: &'a InterventionPolicy,
    pub limits: EffectiveLimits,
    pub usage: UsageToday,
    pub now: &'a Now,
}

/// Minutes left in the list's daily budget, or `None` when it has none.
pub fn remaining_minutes(limits: &EffectiveLimits, usage: &UsageToday) -> Option<f64> {
    (limits.daily_minutes != NO_LIMIT).then(|| (limits.daily_minutes as f64 - usage.list_minutes).max(0.0))
}

/// Passes still available today for this target, or `None` when there is no limit.
pub fn passes_left(limits: &EffectiveLimits, usage: &UsageToday) -> Option<i64> {
    (limits.max_passes_per_day != NO_LIMIT).then(|| (limits.max_passes_per_day - usage.passes).max(0))
}

/// The most this pass may be, or `None` when nothing caps it.
pub fn pass_ceiling(limits: &EffectiveLimits, usage: &UsageToday) -> Option<f64> {
    let remaining = remaining_minutes(limits, usage);
    let per_pass = (limits.max_minutes_per_pass != NO_LIMIT).then_some(limits.max_minutes_per_pass as f64);
    match (per_pass, remaining) {
        (None, r) => r,
        (Some(p), None) => Some(p),
        (Some(p), Some(r)) => Some(p.min(r)),
    }
}

pub fn clamp_minutes(minutes: f64, ceiling: Option<f64>) -> f64 {
    match ceiling {
        None => minutes.max(1.0),
        Some(c) => minutes.min(c).max(1.0),
    }
}

/// Why no pass can be had right now, whatever the reason says — or `None`.
/// Shown on the block screen before anyone types, and checked again on submit.
pub fn unavailable_reason(policy: &InterventionPolicy, limits: &EffectiveLimits, usage: &UsageToday, now: &Now) -> Option<String> {
    if is_in_any_window(&policy.always_blocked_windows, now) {
        return Some("This is inside the hours you set as always blocked.".into());
    }
    if limits.max_passes_per_day != NO_LIMIT && usage.passes >= limits.max_passes_per_day {
        return Some(format!("You've used all {} of today's passes for this one.", limits.max_passes_per_day));
    }
    if limits.daily_minutes != NO_LIMIT && usage.list_minutes >= limits.daily_minutes as f64 {
        return Some(format!("This list has used its full {} minutes for today.", limits.daily_minutes));
    }
    None
}

/// The pre-flight check. A denial means nothing is asked of anyone; `None`
/// means the request may go on to a reason pass or the model.
pub fn check_request(reason: &str, context: &GateContext) -> Option<NegotiationOutcome> {
    let denied = |message: String| Some(NegotiationOutcome::Denied { message });
    if context.mode == InterventionMode::Block {
        return denied(format!(
            "“{}” has no way through. Change that in Block List if you meant to allow one.",
            context.list_name
        ));
    }
    if (reason.trim().encode_utf16().count() as i64) < context.limits.min_reason_length {
        return denied(format!("Say a bit more — at least {} characters.", context.limits.min_reason_length));
    }
    if let Some(blocked) = unavailable_reason(context.policy, &context.limits, &context.usage, context.now) {
        return denied(blocked);
    }
    if pass_ceiling(&context.limits, &context.usage).is_some_and(|c| c <= 0.0) {
        return denied("This list has no minutes left today.".into());
    }
    None
}

/// Whole minutes; a fractional ceiling rounds down so a cap is never exceeded.
fn whole(minutes: f64) -> i64 {
    (minutes.floor() as i64).max(1)
}

/// The written-reason pass: the list's usual minutes, inside the ceiling.
pub fn reason_pass(limits: &EffectiveLimits, usage: &UsageToday) -> NegotiationOutcome {
    let minutes = whole(clamp_minutes(limits.reason_pass_minutes as f64, pass_ceiling(limits, usage)));
    NegotiationOutcome::Granted {
        minutes,
        message: format!("{minutes} minutes. Make them count."),
        fallback: true,
    }
}

/// Turns the model's verdict into what happens. A `None` verdict (unreachable
/// or unreadable) grants the fallback pass, explained by `unavailable_message`.
/// An allow with no time in it is a deny rather than a zero-minute unlock,
/// which would open and re-block in the same breath.
pub fn resolve_verdict(verdict: Option<&Verdict>, unavailable_message: &str, limits: &EffectiveLimits, usage: &UsageToday) -> NegotiationOutcome {
    let ceiling = pass_ceiling(limits, usage);
    let Some(verdict) = verdict else {
        let minutes = whole(clamp_minutes(limits.reason_pass_minutes as f64, ceiling));
        return NegotiationOutcome::Granted {
            minutes,
            message: format!("{unavailable_message} Falling back to your usual {minutes} minutes."),
            fallback: true,
        };
    };
    if verdict.decision == Decision::Deny || verdict.minutes <= 0 {
        return NegotiationOutcome::Denied { message: verdict.message.clone() };
    }
    let minutes = whole(clamp_minutes(verdict.minutes as f64, ceiling));
    // The model writes its message assuming its own number. When a limit cuts
    // that down, say so plainly — otherwise the screen promises five hours and
    // quietly hands out fifteen minutes.
    let cap_note = if minutes < verdict.minutes {
        format!(
            " Granted {}, not {}: this list's limits cap it. Raise them in the list's Options → Limits.",
            describe_minutes(minutes),
            describe_minutes(verdict.minutes)
        )
    } else {
        String::new()
    };
    NegotiationOutcome::Granted { minutes, message: format!("{}{cap_note}", verdict.message), fallback: false }
}

// -- verdicts ---------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Allow,
    Deny,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Verdict {
    pub decision: Decision,
    pub minutes: i64,
    pub message: String,
    /// Entries the model chose to unlock. Checked against the list by the planner.
    pub targets: Vec<String>,
    /// The model chose to unlock everything in the list.
    #[serde(default, rename = "wholeList")]
    pub whole_list: bool,
}

/// The most a single verdict may propose: a day.
pub const MAX_VERDICT_MINUTES: i64 = 1440;
const MAX_MESSAGE_LENGTH: usize = 280;

/// The first `{ … }` span (inside a code fence if there is one), parsed.
pub fn extract_json(text: &str) -> Option<Value> {
    let candidate = fenced(text).unwrap_or(text);
    let start = candidate.find('{')?;
    let end = candidate.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str(&candidate[start..=end]).ok()
}

fn fenced(text: &str) -> Option<&str> {
    let open = text.find("```")?;
    let mut rest = &text[open + 3..];
    if rest.len() >= 4 && rest[..4].eq_ignore_ascii_case("json") {
        rest = &rest[4..];
    }
    let rest = rest.trim_start();
    let close = rest.find("```")?;
    Some(&rest[..close])
}

/// Reads a verdict from an already-parsed object. Lenient: minutes are rounded
/// and clamped rather than refused. `None` when a field is missing or the wrong type.
pub fn read_verdict(value: &Value) -> Option<Verdict> {
    let map = value.as_object()?;
    let decision = match map.get("decision")?.as_str()?.to_lowercase().as_str() {
        "allow" => Decision::Allow,
        "deny" => Decision::Deny,
        _ => return None,
    };
    let minutes = match map.get("minutes")? {
        Value::String(s) => s.trim().parse::<f64>().ok()?,
        other => other.as_f64()?,
    };
    if !minutes.is_finite() {
        return None;
    }
    let message = map.get("message")?.as_str()?;
    let targets = map
        .get("targets")
        .and_then(Value::as_array)
        .map(|t| t.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    Some(Verdict {
        decision,
        minutes: js_round(minutes).clamp(0, MAX_VERDICT_MINUTES),
        message: slice_chars(message.trim(), MAX_MESSAGE_LENGTH),
        targets,
        whole_list: map.get("wholeList") == Some(&Value::Bool(true)),
    })
}

/// Reads a verdict out of whatever text the model sent back.
pub fn parse_verdict(raw: &str) -> Option<Verdict> {
    read_verdict(&extract_json(raw)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::effective_limits;
    use crate::time::local;

    const NONE: UsageToday = UsageToday { passes: 0, minutes: 0.0, list_minutes: 0.0 };

    fn limits() -> EffectiveLimits {
        EffectiveLimits { min_reason_length: 5, ..effective_limits(None, &InterventionPolicy::default()) }
    }

    fn check(reason: &str, mode: InterventionMode, limits: EffectiveLimits, usage: UsageToday) -> Option<NegotiationOutcome> {
        let policy = InterventionPolicy::default();
        let now = local(2026, 9, 23, 10, 0);
        check_request(reason, &GateContext { mode, list_name: "Focus", policy: &policy, limits, usage, now: &now })
    }

    #[test]
    fn check_request_refusals_and_pass() {
        assert!(matches!(check("a real reason", InterventionMode::Block, limits(), NONE), Some(NegotiationOutcome::Denied { .. })));
        assert!(matches!(check("hi", InterventionMode::Negotiate, limits(), NONE), Some(NegotiationOutcome::Denied { .. })));
        let used = UsageToday { passes: 2, ..NONE };
        assert!(matches!(
            check("a real reason", InterventionMode::Negotiate, EffectiveLimits { max_passes_per_day: 2, ..limits() }, used),
            Some(NegotiationOutcome::Denied { .. })
        ));
        assert_eq!(
            check("a real reason", InterventionMode::Negotiate, EffectiveLimits { max_passes_per_day: 0, daily_minutes: 0, ..limits() }, NONE),
            None
        );
    }

    #[test]
    fn ceiling() {
        let usage = UsageToday { list_minutes: 50.0, ..NONE };
        assert_eq!(pass_ceiling(&EffectiveLimits { max_minutes_per_pass: 60, daily_minutes: 90, ..limits() }, &usage), Some(40.0));
        assert_eq!(pass_ceiling(&EffectiveLimits { max_minutes_per_pass: 0, daily_minutes: 0, ..limits() }, &NONE), None);
    }

    fn allow(minutes: i64) -> Verdict {
        Verdict { decision: Decision::Allow, minutes, message: "Enjoy.".into(), targets: vec![], whole_list: false }
    }

    #[test]
    fn resolve() {
        let open = EffectiveLimits { max_minutes_per_pass: 0, daily_minutes: 0, ..limits() };
        assert_eq!(
            resolve_verdict(Some(&allow(300)), "", &open, &NONE),
            NegotiationOutcome::Granted { minutes: 300, message: "Enjoy.".into(), fallback: false }
        );
        let capped = EffectiveLimits { max_minutes_per_pass: 15, daily_minutes: 0, ..limits() };
        match resolve_verdict(Some(&allow(300)), "", &capped, &NONE) {
            NegotiationOutcome::Granted { minutes, message, .. } => {
                assert_eq!(minutes, 15);
                assert!(message.contains("Granted 15 minutes, not 5 hours"));
            }
            other => panic!("{other:?}"),
        }
        assert!(matches!(resolve_verdict(Some(&allow(0)), "", &limits(), &NONE), NegotiationOutcome::Denied { .. }));
        assert_eq!(
            resolve_verdict(None, "Nobody's home.", &EffectiveLimits { reason_pass_minutes: 5, ..limits() }, &NONE),
            NegotiationOutcome::Granted { minutes: 5, message: "Nobody's home. Falling back to your usual 5 minutes.".into(), fallback: true }
        );
    }

    #[test]
    fn parses_verdicts() {
        assert_eq!(
            parse_verdict(r#"{"decision":"allow","minutes":30,"message":"Go.","targets":["slack.com"]}"#),
            Some(Verdict { decision: Decision::Allow, minutes: 30, message: "Go.".into(), targets: vec!["slack.com".into()], whole_list: false })
        );
        let raw = "Sure!\n```json\n{\"decision\": \"DENY\", \"minutes\": 0, \"message\": \"Not now.\"}\n```";
        assert_eq!(parse_verdict(raw).unwrap().decision, Decision::Deny);
        assert_eq!(parse_verdict(r#"{"decision":"allow","minutes":9999.6,"message":"ok"}"#).unwrap().minutes, 1440);
        assert_eq!(parse_verdict(r#"{"decision":"allow","minutes":"45","message":"ok"}"#).unwrap().minutes, 45);
        assert_eq!(parse_verdict(r#"{"decision":"allow","message":"no minutes"}"#), None);
        assert_eq!(parse_verdict("I would allow this."), None);
    }
}
