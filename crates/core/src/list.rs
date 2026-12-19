//! One change to a list, and the functions that apply it.
//!
//! The screens and the in-app agent both express list changes as `ListEdit`s
//! and fold them with `apply_list_edit`, so a list can only be changed one way.
//! An `addRule` for an app carries a bundle id: resolving "Discord" to one is
//! input parsing, done by the command validator before an edit is built.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::model::{
    sanitize_limits, BlockList, InterventionMode, LimitKey, ListLimits, PassScope, RuleEffect, RuleKind,
    MAX_CUSTOM_INSTRUCTIONS,
};
use crate::json::slice_chars;
use crate::rules::{add_rule, remove_rule, update_rule};
use crate::schedule::{Schedule, ScheduleWindow};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ListEdit {
    SetName { name: String },
    SetMode { mode: InterventionMode },
    SetSchedule { schedule: Schedule },
    SetInstructions { instructions: String },
    SetPassScope { scope: PassScope },
    /// `None` clears the override, so the list follows the default again.
    SetLimit { key: LimitKey, value: Option<f64> },
    /// `effect` defaults to block.
    AddRule {
        kind: RuleKind,
        value: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effect: Option<RuleEffect>,
    },
    /// Replaces a rule's kind and value, keeping its id. `effect` left out keeps the rule's own.
    #[serde(rename_all = "camelCase")]
    UpdateRule {
        rule_id: String,
        kind: RuleKind,
        value: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effect: Option<RuleEffect>,
    },
    #[serde(rename_all = "camelCase")]
    RemoveRule { rule_id: String },
}

impl ListEdit {
    pub fn type_name(&self) -> &'static str {
        match self {
            ListEdit::SetName { .. } => "setName",
            ListEdit::SetMode { .. } => "setMode",
            ListEdit::SetSchedule { .. } => "setSchedule",
            ListEdit::SetInstructions { .. } => "setInstructions",
            ListEdit::SetPassScope { .. } => "setPassScope",
            ListEdit::SetLimit { .. } => "setLimit",
            ListEdit::AddRule { .. } => "addRule",
            ListEdit::UpdateRule { .. } => "updateRule",
            ListEdit::RemoveRule { .. } => "removeRule",
        }
    }
}

// -- sections ---------------------------------------------------------------

pub fn new_list(name: &str, mode: InterventionMode, make_id: &mut dyn FnMut() -> String) -> BlockList {
    BlockList {
        id: make_id(),
        name: name.trim().to_string(),
        enabled: true,
        rules: vec![],
        schedule: Schedule::default(),
        intervention_mode: mode,
        instructions: String::new(),
        limits: ListLimits::default(),
        pass_scope: PassScope::Entry,
    }
}

/// Days are de-duplicated and sorted, and a window without an id gets one. The
/// validator has already refused days and times that make no sense.
pub fn with_schedule(list: &BlockList, schedule: &Schedule, make_id: &mut dyn FnMut() -> String) -> BlockList {
    let windows = schedule
        .windows
        .iter()
        .map(|w| ScheduleWindow {
            id: if w.id.is_empty() { make_id() } else { w.id.clone() },
            days: sorted_days(&w.days),
            start: w.start.clone(),
            end: w.end.clone(),
        })
        .collect();
    BlockList { schedule: Schedule { mode: schedule.mode, windows }, ..list.clone() }
}

pub fn sorted_days(days: &[i64]) -> Vec<i64> {
    let mut out = days.to_vec();
    out.sort_unstable();
    out.dedup();
    out
}

/// Clamped to the limit's range; `None` clears the override so the default applies.
pub fn with_limit(list: &BlockList, key: LimitKey, value: Option<f64>) -> BlockList {
    let mut raw = serde_json::to_value(list.limits).unwrap_or(Value::Null);
    if let Some(map) = raw.as_object_mut() {
        map.insert(key.as_str().into(), value.map(Value::from).unwrap_or(Value::Null));
    }
    BlockList { limits: sanitize_limits(&raw), ..list.clone() }
}

/// Folds one edit onto a list. Errors only for rule input that can't be a rule.
pub fn apply_list_edit(
    list: &BlockList,
    edit: &ListEdit,
    make_id: &mut dyn FnMut() -> String,
) -> Result<BlockList, String> {
    Ok(match edit {
        ListEdit::SetName { name } => BlockList { name: name.trim().to_string(), ..list.clone() },
        ListEdit::SetMode { mode } => BlockList { intervention_mode: *mode, ..list.clone() },
        ListEdit::SetSchedule { schedule } => with_schedule(list, schedule, make_id),
        ListEdit::SetInstructions { instructions } => BlockList {
            instructions: slice_chars(instructions.trim(), MAX_CUSTOM_INSTRUCTIONS),
            ..list.clone()
        },
        ListEdit::SetPassScope { scope } => BlockList { pass_scope: *scope, ..list.clone() },
        ListEdit::SetLimit { key, value } => with_limit(list, *key, *value),
        ListEdit::AddRule { kind, value, label, effect } => BlockList {
            rules: add_rule(&list.rules, *kind, value, label.as_deref(), effect.unwrap_or(RuleEffect::Block), make_id)?,
            ..list.clone()
        },
        ListEdit::UpdateRule { rule_id, kind, value, label, effect } => BlockList {
            rules: update_rule(&list.rules, rule_id, *kind, value, label.as_deref(), *effect)?,
            ..list.clone()
        },
        ListEdit::RemoveRule { rule_id } => BlockList { rules: remove_rule(&list.rules, rule_id), ..list.clone() },
    })
}

pub struct EditOutcome {
    pub list: BlockList,
    /// The edits that actually changed something, in order, each with the list it was applied to.
    pub changed: Vec<(ListEdit, BlockList)>,
}

/// Folds every edit in order. Edits that change nothing are left out of `changed`.
pub fn apply_list_edits(
    list: &BlockList,
    edits: &[ListEdit],
    make_id: &mut dyn FnMut() -> String,
) -> Result<EditOutcome, String> {
    let mut current = list.clone();
    let mut changed = vec![];
    for edit in edits {
        let next = apply_list_edit(&current, edit, make_id)?;
        if next != current {
            changed.push((edit.clone(), current.clone()));
        }
        current = next;
    }
    Ok(EditOutcome { list: current, changed })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schedule::ScheduleMode;

    fn ids() -> impl FnMut() -> String {
        let mut n = 0;
        move || {
            n += 1;
            format!("id{n}")
        }
    }

    fn base() -> BlockList {
        new_list("Focus", InterventionMode::Block, &mut ids())
    }

    #[test]
    fn renames_trimmed() {
        let list = apply_list_edit(&base(), &ListEdit::SetName { name: "  Deep  ".into() }, &mut ids()).unwrap();
        assert_eq!(list.name, "Deep");
    }

    #[test]
    fn schedule_days_sorted_and_ids_filled() {
        let schedule = Schedule {
            mode: ScheduleMode::During,
            windows: vec![ScheduleWindow { id: "".into(), days: vec![5, 1, 1], start: "09:00".into(), end: "17:00".into() }],
        };
        let list = apply_list_edit(&base(), &ListEdit::SetSchedule { schedule }, &mut ids()).unwrap();
        assert_eq!(list.schedule.windows[0].days, vec![1, 5]);
        assert!(!list.schedule.windows[0].id.is_empty());
    }

    #[test]
    fn limits_clamp_and_clear() {
        let list = apply_list_edit(&base(), &ListEdit::SetLimit { key: LimitKey::MaxPassesPerDay, value: Some(99.0) }, &mut ids()).unwrap();
        assert_eq!(list.limits.max_passes_per_day, Some(50));
        let list = apply_list_edit(&list, &ListEdit::SetLimit { key: LimitKey::MaxPassesPerDay, value: None }, &mut ids()).unwrap();
        assert_eq!(list.limits.max_passes_per_day, None);
        let list = apply_list_edit(&list, &ListEdit::SetLimit { key: LimitKey::ReasonPassMinutes, value: Some(0.0) }, &mut ids()).unwrap();
        assert_eq!(list.limits.reason_pass_minutes, Some(1));
    }

    #[test]
    fn instructions_trimmed_and_bounded() {
        let long = "x".repeat(3000);
        let list = apply_list_edit(&base(), &ListEdit::SetInstructions { instructions: format!("  {long} ") }, &mut ids()).unwrap();
        assert_eq!(list.instructions.len(), MAX_CUSTOM_INSTRUCTIONS);
    }

    #[test]
    fn edits_that_change_nothing_are_not_reported() {
        let edits = vec![
            ListEdit::SetName { name: "Focus".into() },
            ListEdit::AddRule { kind: RuleKind::Domain, value: "youtube.com".into(), label: None, effect: None },
            ListEdit::AddRule { kind: RuleKind::Domain, value: "www.youtube.com".into(), label: None, effect: None },
        ];
        let outcome = apply_list_edits(&base(), &edits, &mut ids()).unwrap();
        assert_eq!(outcome.changed.len(), 1);
        assert_eq!(outcome.list.rules.len(), 1);
    }

    #[test]
    fn update_keeps_effect_unless_given() {
        let mut make = ids();
        let list = apply_list_edit(
            &base(),
            &ListEdit::AddRule { kind: RuleKind::Domain, value: "a.com".into(), label: None, effect: Some(RuleEffect::Allow) },
            &mut make,
        )
        .unwrap();
        let id = list.rules[0].id.clone();
        let list = apply_list_edit(
            &list,
            &ListEdit::UpdateRule { rule_id: id, kind: RuleKind::Domain, value: "b.com".into(), label: None, effect: None },
            &mut make,
        )
        .unwrap();
        assert!(list.rules[0].is_allow());
        assert_eq!(list.rules[0].value, "b.com");
    }

    #[test]
    fn remove_unknown_rule_is_a_no_op() {
        let list = apply_list_edit(&base(), &ListEdit::RemoveRule { rule_id: "nope".into() }, &mut ids()).unwrap();
        assert_eq!(list, base_with_same_id(&list));
    }

    fn base_with_same_id(list: &BlockList) -> BlockList {
        BlockList { id: list.id.clone(), ..base() }
    }
}
