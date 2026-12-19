//! How lists, rules, limits, and edits read in a sentence — for the action log,
//! the agent's view of the app, and the summary a command returns.

use crate::list::ListEdit;
use crate::model::{BlockList, BlockRule, InterventionMode, LimitKey, PassScope, RuleEffect, RuleKind, NO_LIMIT};
use crate::schedule::{Schedule, ScheduleMode, ScheduleWindow};

fn limit_words(key: LimitKey) -> (&'static str, &'static str, bool) {
    match key {
        LimitKey::MaxMinutesPerPass => ("longest pass", " min", true),
        LimitKey::DailyMinutes => ("minutes per day", " min", true),
        LimitKey::MaxPassesPerDay => ("passes per day", "", true),
        LimitKey::ReasonPassMinutes => ("reason pass", " min", false),
        LimitKey::BreatheSeconds => ("breathe delay", " s", false),
        LimitKey::MinReasonLength => ("shortest reason", " characters", false),
    }
}

pub fn mode_words(mode: InterventionMode) -> &'static str {
    match mode {
        InterventionMode::Block => "hard block",
        InterventionMode::Reason => "write a reason",
        InterventionMode::Negotiate => "negotiate",
        InterventionMode::AiCheck => "AI check, then negotiate",
    }
}

/// JavaScript's number-to-string for the values limits hold.
pub fn num_text(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

/// "no limit", "15 min", "default" — how a limit value reads in a summary.
pub fn describe_limit_value(key: LimitKey, value: Option<f64>) -> String {
    let Some(value) = value else { return "default".into() };
    let (_, unit, zero_is_none) = limit_words(key);
    if zero_is_none && value == NO_LIMIT as f64 {
        return "no limit".into();
    }
    format!("{}{unit}", num_text(value))
}

pub fn limit_label(key: LimitKey) -> &'static str {
    limit_words(key).0
}

const DAY_NAMES: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

pub fn describe_window(window: &ScheduleWindow) -> String {
    let days: Vec<&str> = window
        .days
        .iter()
        .map(|d| usize::try_from(*d).ok().and_then(|d| DAY_NAMES.get(d)).copied().unwrap_or("?"))
        .collect();
    format!("{} {}–{}", days.join(","), window.start, window.end)
}

pub fn describe_schedule(schedule: &Schedule) -> String {
    let windows: Vec<String> = schedule.windows.iter().map(describe_window).collect();
    match schedule.mode {
        ScheduleMode::Always => "always".into(),
        ScheduleMode::During => format!("during {}", windows.join("; ")),
        ScheduleMode::Outside => format!("outside {}", windows.join("; ")),
    }
}

/// What a rule picks out: "youtube.com", "text “shorts”", "every website", "Discord".
pub fn describe_rule_target(kind: RuleKind, value: &str, label: Option<&str>) -> String {
    match kind {
        RuleKind::Text => format!("text “{value}”"),
        RuleKind::Pattern if value == "*" => "every website".into(),
        RuleKind::Pattern => format!("pattern “{value}”"),
        RuleKind::App => label.unwrap_or(value).to_string(),
        _ => value.to_string(),
    }
}

/// The target, marked when the rule allows rather than blocks.
pub fn describe_rule_parts(kind: RuleKind, value: &str, label: Option<&str>, effect: Option<RuleEffect>) -> String {
    let target = describe_rule_target(kind, value, label);
    if effect == Some(RuleEffect::Allow) {
        format!("{target} (allowed)")
    } else {
        target
    }
}

pub fn describe_rule(rule: &BlockRule) -> String {
    describe_rule_parts(rule.kind, &rule.value, rule.label.as_deref(), rule.effect)
}

/// "15 minutes", "5 hours", "1 h 30 min".
pub fn describe_minutes(minutes: i64) -> String {
    if minutes < 60 {
        return format!("{minutes} minute{}", if minutes == 1 { "" } else { "s" });
    }
    let hours = minutes / 60;
    let rest = minutes % 60;
    if rest == 0 {
        return format!("{hours} hour{}", if hours == 1 { "" } else { "s" });
    }
    format!("{hours} h {rest} min")
}

/// "a", "a and b", "a, b and c".
pub fn join_words(words: &[String]) -> String {
    match words.len() {
        0 => String::new(),
        1 => words[0].clone(),
        n => format!("{} and {}", words[..n - 1].join(", "), words[n - 1]),
    }
}

/// A short phrase for one edit, as it appears in an applied summary.
pub fn describe_list_edit(edit: &ListEdit, before: &BlockList) -> String {
    match edit {
        ListEdit::SetName { name } => format!("renamed to “{}”", name.trim()),
        ListEdit::SetMode { mode } => format!("way through → {}", mode_words(*mode)),
        ListEdit::SetSchedule { schedule } => format!("schedule → {}", describe_schedule(schedule)),
        ListEdit::SetInstructions { instructions } => {
            if instructions.trim().is_empty() { "cleared instructions".into() } else { "updated instructions".into() }
        }
        ListEdit::SetPassScope { scope } => match scope {
            PassScope::Entry => "a pass unlocks → just what was asked for".into(),
            PassScope::List => "a pass unlocks → the whole list".into(),
        },
        ListEdit::SetLimit { key, value } => format!("{} → {}", limit_label(*key), describe_limit_value(*key, *value)),
        ListEdit::AddRule { kind, value, label, effect } => {
            format!("added {}", describe_rule_parts(*kind, value, label.as_deref(), *effect))
        }
        ListEdit::UpdateRule { rule_id, kind, value, label, effect } => {
            let to = describe_rule_parts(*kind, value, label.as_deref(), *effect);
            match before.rules.iter().find(|r| &r.id == rule_id) {
                Some(rule) => format!("changed {} to {to}", describe_rule(rule)),
                None => format!("changed a rule to {to}"),
            }
        }
        ListEdit::RemoveRule { rule_id } => match before.rules.iter().find(|r| &r.id == rule_id) {
            Some(rule) => format!("removed {}", describe_rule(rule)),
            None => "removed a rule".into(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words() {
        assert_eq!(describe_minutes(1), "1 minute");
        assert_eq!(describe_minutes(120), "2 hours");
        assert_eq!(describe_minutes(90), "1 h 30 min");
        assert_eq!(join_words(&["a".into(), "b".into(), "c".into()]), "a, b and c");
        assert_eq!(describe_limit_value(LimitKey::DailyMinutes, Some(0.0)), "no limit");
        assert_eq!(describe_limit_value(LimitKey::BreatheSeconds, Some(0.0)), "0 s");
        assert_eq!(describe_rule_target(RuleKind::Pattern, "*", None), "every website");
    }
}
