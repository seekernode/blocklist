//! What an agent outside the app may change. Any local process holding the
//! agent token can send commands and nobody is at the keyboard, so an outside
//! agent may only make blocking stricter. Anything that could let something
//! through is refused; a pass is asked for through the list's own way
//! through, like the block screen does, so the list's mode and limits decide.

use super::command::Command;
use crate::breaks::BreakEdit;
use crate::list::ListEdit;
use crate::model::{clamp_limit, effective_limits, BlockList, BlocklistConfig, InterventionMode, LimitKey, PassScope, RuleEffect};
use crate::schedule::ScheduleMode;
use crate::settings::SettingEdit;

/// Why the command is refused for an outside agent, or `None` when it only
/// tightens. `edits` are the validator's resolved edits, so an app named by
/// name has already become its rule.
pub fn outside_refusal(command: &Command, edits: &[ListEdit], list_id: Option<&str>, config: &BlocklistConfig) -> Option<String> {
    loosens(command, edits, list_id, config).map(|what| {
        format!(
            "An outside agent can only make blocking stricter, and {what} could loosen it. \
             Ask the user to do it in Block List, or use request_pass to ask for a pass the way the block screen does."
        )
    })
}

fn loosens(command: &Command, edits: &[ListEdit], list_id: Option<&str>, config: &BlocklistConfig) -> Option<&'static str> {
    match command {
        // A new list only adds blocking; its allow rules only carve out its own blocks.
        Command::CreateList { .. } => None,
        Command::AddRules { .. } | Command::EditList { .. } => {
            let Some(list) = config.lists.iter().find(|l| Some(l.id.as_str()) == list_id) else {
                return Some("changing a list that isn't there");
            };
            edits.iter().find_map(|edit| list_edit_loosens(edit, list, config))
        }
        Command::RemoveRules { .. } => Some("removing rules"),
        Command::DeleteList { .. } => Some("deleting a list"),
        Command::SetListEnabled { enabled, .. } => (!enabled).then_some("turning a list off"),
        Command::ChangeSetting { edit } => setting_loosens(edit, config),
        Command::ChangeBreaks { edit } => match edit {
            BreakEdit::SetBreaksEnabled { enabled: true }
            | BreakEdit::ResumeBreaks
            | BreakEdit::TakeBreakNow { .. }
            | BreakEdit::SetHideFromScreenSharing { .. } => None,
            _ => Some("changing breaks"),
        },
        Command::Relock { .. } => None,
    }
}

fn list_edit_loosens(edit: &ListEdit, list: &BlockList, config: &BlocklistConfig) -> Option<&'static str> {
    match edit {
        ListEdit::SetName { .. } => None,
        ListEdit::AddRule { effect, .. } => (*effect == Some(RuleEffect::Allow)).then_some("an allow rule"),
        ListEdit::SetMode { mode } => {
            (*mode != InterventionMode::Block && *mode != list.intervention_mode).then_some("changing how the list lets someone through")
        }
        ListEdit::SetSchedule { schedule } => {
            (schedule.mode != ScheduleMode::Always && *schedule != list.schedule).then_some("changing when the list applies")
        }
        ListEdit::SetInstructions { instructions } => {
            (instructions.trim() != list.instructions.trim()).then_some("changing the list's instructions for the negotiator")
        }
        ListEdit::SetPassScope { scope } => {
            (*scope != PassScope::Entry && *scope != list.pass_scope).then_some("a pass that unlocks the whole list")
        }
        ListEdit::SetLimit { key, value } => {
            let current = effective_limits(Some(list), &config.policy).get(*key);
            let next = match value {
                Some(v) => clamp_limit(*key, *v),
                None => effective_limits(None, &config.policy).get(*key),
            };
            (!stricter_or_same(*key, current, next)).then_some("a looser limit")
        }
        ListEdit::UpdateRule { .. } => Some("editing a rule"),
        ListEdit::RemoveRule { .. } => Some("removing rules"),
    }
}

fn setting_loosens(edit: &SettingEdit, config: &BlocklistConfig) -> Option<&'static str> {
    let policy = &config.policy;
    match edit {
        SettingEdit::SetBlocking { enabled } => (!enabled).then_some("turning blocking off"),
        SettingEdit::SetSystemProxy { enabled } => (!enabled).then_some("turning the system proxy off"),
        SettingEdit::PauseAll { .. } => Some("pausing blocking"),
        SettingEdit::ResumeBlocking => None,
        SettingEdit::SetAlwaysBlockedWindows { windows } => {
            (!policy.always_blocked_windows.iter().all(|w| windows.contains(w))).then_some("removing always-blocked hours")
        }
        SettingEdit::SetDefaultMode { mode } => {
            (*mode != InterventionMode::Block && *mode != policy.default_mode).then_some("changing the default way through")
        }
        SettingEdit::SetDefaultLimit { key, value } => {
            let current = effective_limits(None, policy).get(*key);
            (!stricter_or_same(*key, current, clamp_limit(*key, *value))).then_some("a looser default limit")
        }
        SettingEdit::SetHouseRules { text } => (text.trim() != policy.house_rules.trim()).then_some("changing the house rules"),
        SettingEdit::SetExtraInstructions { text } => {
            (text.trim() != policy.custom_instructions.trim()).then_some("changing the negotiator's instructions")
        }
        SettingEdit::SetHeadsUpMinutes { .. } | SettingEdit::SetBlockPage { .. } => None,
    }
}

/// For the three "0 = no limit" keys, 0 is the loosest value, not the strictest.
fn stricter_or_same(key: LimitKey, current: i64, next: i64) -> bool {
    if next == current {
        return true;
    }
    match key {
        LimitKey::MaxMinutesPerPass | LimitKey::DailyMinutes | LimitKey::MaxPassesPerDay => {
            next != 0 && (current == 0 || next < current)
        }
        LimitKey::ReasonPassMinutes => next < current,
        LimitKey::BreatheSeconds | LimitKey::MinReasonLength => next > current,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::commands::{run_command, Caller, CommandContext, CommandResult, Effect, InstalledAppRef};
    use crate::fixtures::*;
    use crate::model::{BlockList, ListLimits, RuleKind::*};
    use crate::time::local;

    fn config() -> BlocklistConfig {
        let focus = BlockList {
            id: "focus".into(),
            name: "Focus".into(),
            limits: ListLimits { max_passes_per_day: Some(3), ..ListLimits::default() },
            ..list_with(vec![rule_id(Domain, "youtube.com", "r1", None)])
        };
        let mut config = make_config(vec![focus]);
        config.policy.always_blocked_windows =
            serde_json::from_value(json!([{ "id": "w1", "days": [1], "start": "09:00", "end": "12:00" }])).unwrap();
        config
    }

    fn apps() -> Vec<InstalledAppRef> {
        vec![InstalledAppRef { bundle_id: "com.hnc.Discord".into(), name: "Discord".into() }]
    }

    fn run(raw: Value, caller: Caller) -> CommandResult {
        let (config, apps) = (config(), apps());
        let ctx = CommandContext { config: &config, grants: &[], installed_apps: Some(&apps) };
        run_command(&raw, caller, &ctx, &local(2026, 9, 23, 10, 0)).result
    }

    fn applied(raw: Value) -> bool {
        matches!(run(raw, Caller::Outside), CommandResult::Applied { .. })
    }

    fn refused_only_outside(raw: Value) {
        assert!(
            matches!(run(raw.clone(), Caller::Outside), CommandResult::Rejected { ref reason } if reason.starts_with("An outside agent")),
            "{raw}"
        );
        assert!(matches!(run(raw.clone(), Caller::Assistant), CommandResult::Applied { .. }), "{raw}");
    }

    fn set_limit(key: &str, value: Value) -> Value {
        json!({ "type": "editList", "list": "Focus", "edits": [{ "type": "setLimit", "key": key, "value": value }] })
    }

    #[test]
    fn outside_agents_can_tighten() {
        let (config, apps) = (config(), apps());
        let ctx = CommandContext { config: &config, grants: &[], installed_apps: Some(&apps) };
        let raw = json!({ "type": "addRules", "list": "Focus", "rules": [{ "kind": "app", "value": "com.hnc.Discord" }] });
        let out = run_command(&raw, Caller::Outside, &ctx, &local(2026, 9, 23, 10, 0));
        let Effect::Config(after) = out.effect else { panic!("{:?}", out.result) };
        assert!(after.lists[0].rules.iter().any(|r| r.value == "com.hnc.discord"));

        assert!(applied(json!({ "type": "createList", "name": "Evenings", "rules": [{ "kind": "domain", "value": "x.com" }] })));
        assert!(applied(json!({ "type": "setListEnabled", "list": "Focus", "enabled": true })));
        assert!(applied(json!({ "type": "changeSetting", "edit": { "type": "resumeBlocking" } })));
        assert!(applied(json!({ "type": "editList", "list": "Focus", "edits": [{ "type": "setMode", "mode": "block" }] })));
        assert!(applied(json!({ "type": "changeBreaks", "edit": { "type": "takeBreakNow", "kind": "eye" } })));
    }

    #[test]
    fn outside_agents_cannot_loosen() {
        refused_only_outside(json!({ "type": "removeRules", "list": "Focus", "rules": ["youtube.com"] }));
        refused_only_outside(json!({ "type": "deleteList", "list": "Focus" }));
        refused_only_outside(json!({ "type": "setListEnabled", "list": "Focus", "enabled": false }));
        refused_only_outside(json!({ "type": "changeSetting", "edit": { "type": "setBlocking", "enabled": false } }));
        refused_only_outside(json!({ "type": "changeSetting", "edit": { "type": "pauseAll", "minutes": 15 } }));
        refused_only_outside(json!({
            "type": "addRules", "list": "Focus",
            "rules": [{ "kind": "domain", "value": "music.youtube.com", "effect": "allow" }]
        }));
        refused_only_outside(json!({ "type": "editList", "list": "Focus", "edits": [{ "type": "setMode", "mode": "reason" }] }));
        refused_only_outside(json!({ "type": "editList", "list": "Focus", "edits": [{ "type": "setPassScope", "scope": "list" }] }));
        refused_only_outside(json!({
            "type": "editList", "list": "Focus",
            "edits": [{ "type": "updateRule", "ruleId": "r1", "kind": "domain", "value": "youtu.be" }]
        }));
        refused_only_outside(json!({ "type": "changeSetting", "edit": { "type": "setAlwaysBlockedWindows", "windows": [] } }));
        refused_only_outside(json!({ "type": "changeBreaks", "edit": { "type": "pauseBreaks", "minutes": 30 } }));
        // One loosening edit sinks the whole command.
        refused_only_outside(json!({
            "type": "editList", "list": "Focus",
            "edits": [{ "type": "setName", "name": "Deep work" }, { "type": "setLimit", "key": "maxPassesPerDay", "value": 9 }]
        }));
    }

    #[test]
    fn limits_must_get_stricter_and_zero_means_no_limit() {
        assert!(applied(set_limit("maxPassesPerDay", json!(2))));
        assert!(applied(set_limit("maxPassesPerDay", json!(3))));
        refused_only_outside(set_limit("maxPassesPerDay", json!(0)));
        refused_only_outside(set_limit("maxPassesPerDay", json!(5)));
        // The default is three passes too, so following it again loosens nothing.
        assert!(applied(set_limit("maxPassesPerDay", Value::Null)));

        // No daily budget by default: any budget is stricter.
        assert!(applied(set_limit("dailyMinutes", json!(30))));
        assert!(applied(set_limit("breatheSeconds", json!(60))));
        refused_only_outside(set_limit("breatheSeconds", json!(0)));
        refused_only_outside(set_limit("reasonPassMinutes", json!(30)));
        assert!(applied(json!({ "type": "changeSetting", "edit": { "type": "setDefaultLimit", "key": "minReasonLength", "value": 200 } })));
    }

    #[test]
    fn always_blocked_hours_can_only_grow() {
        assert!(applied(json!({ "type": "changeSetting", "edit": { "type": "setAlwaysBlockedWindows", "windows": [
            { "id": "w1", "days": [1], "start": "09:00", "end": "12:00" },
            { "id": "w2", "days": [2], "start": "09:00", "end": "12:00" }
        ] } })));
    }

    #[test]
    fn outside_agents_cannot_take_an_emergency_exit() {
        let raw = json!({ "type": "changeBreaks", "edit": { "type": "emergencyExit", "phrase": "I need my screen back right now" } });
        assert!(matches!(run(raw, Caller::Outside), CommandResult::Rejected { .. }));
    }
}
