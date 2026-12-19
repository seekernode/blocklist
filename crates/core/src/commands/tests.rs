use serde_json::{json, Value};

use super::*;
use crate::breaks::BreakEdit;
use crate::fixtures::*;
use crate::list::ListEdit;
use crate::model::{BlockList, BlockRule, BlocklistConfig, RuleEffect, RuleKind::*};
use crate::time::local;

fn config() -> BlocklistConfig {
    let hook = BlockList { id: "hook".into(), name: "Morning Hook".into(), ..list_with(vec![rule_id(Domain, "youtube.com", "r1", None)]) };
    let work = BlockList { id: "work".into(), name: "Work Distractions".into(), ..make_list() };
    let weekend = BlockList { id: "weekend".into(), name: "Weekend".into(), ..make_list() };
    make_config(vec![hook, work, weekend])
}

fn apps() -> Vec<InstalledAppRef> {
    [
        ("com.hnc.Discord", "Discord"),
        ("com.tinyspeck.slackmacgap", "Slack"),
        ("com.apple.Music", "Music"),
        ("com.apple.MusicRecognition", "Music Recognition"),
    ]
    .into_iter()
    .map(|(b, n)| InstalledAppRef { bundle_id: b.into(), name: n.into() })
    .collect()
}

fn validate(raw: Value) -> Validation {
    let command = parse_command(&raw).expect("parses");
    let config = config();
    let apps = apps();
    validate_command(&command, &ValidationContext { lists: &config.lists, installed_apps: Some(&apps), active_passes: &[] })
}

fn status(v: &Validation) -> &'static str {
    match v {
        Validation::Resolved { .. } => "resolved",
        Validation::NeedsClarification { .. } => "needsClarification",
        Validation::Rejected { .. } => "rejected",
    }
}

fn run(raw: Value) -> Result<list_commands::ListChange, Validation> {
    let command = parse_command(&raw).expect("parses");
    let config = config();
    let apps = apps();
    let v = validate_command(&command, &ValidationContext { lists: &config.lists, installed_apps: Some(&apps), active_passes: &[] });
    if status(&v) != "resolved" {
        return Err(v);
    }
    Ok(list_commands::apply_list_command(&config, &command, &v, &mut id_maker("new")).expect("applies"))
}

fn list_of(change: &list_commands::ListChange, id: &str) -> BlockList {
    change.config.lists.iter().find(|l| l.id == id).cloned().unwrap()
}

#[test]
fn finds_list_by_unique_prefix() {
    match validate(json!({ "type": "deleteList", "list": { "name": "morning" } })) {
        Validation::Resolved { list_id, .. } => assert_eq!(list_id.as_deref(), Some("hook")),
        other => panic!("{other:?}"),
    }
}

#[test]
fn asks_when_name_fits_several() {
    assert_eq!(status(&validate(json!({ "type": "deleteList", "list": { "name": "w" } }))), "needsClarification");
}

#[test]
fn resolves_app_by_name_and_asks_when_several() {
    match validate(json!({ "type": "addRules", "list": { "id": "work" }, "rules": [{ "kind": "app", "value": "discord" }] })) {
        Validation::Resolved { edits, .. } => assert_eq!(
            edits,
            vec![ListEdit::AddRule { kind: App, value: "com.hnc.discord".into(), label: Some("Discord".into()), effect: None }]
        ),
        other => panic!("{other:?}"),
    }
    assert_eq!(status(&validate(json!({ "type": "addRules", "list": { "id": "work" }, "rules": [{ "kind": "app", "value": "music" }] }))), "resolved");
    assert_eq!(
        status(&validate(json!({ "type": "addRules", "list": { "id": "work" }, "rules": [{ "kind": "app", "value": "mus" }] }))),
        "needsClarification"
    );
}

#[test]
fn refusals() {
    assert_eq!(status(&validate(json!({ "type": "createList", "name": "weekend" }))), "rejected");
    assert_eq!(
        status(&validate(json!({
            "type": "editList", "list": { "id": "work" },
            "edits": [{ "type": "setSchedule", "schedule": { "mode": "during", "windows": [{ "id": "", "days": [], "start": "09:00", "end": "17:00" }] } }]
        }))),
        "rejected"
    );
    assert_eq!(
        status(&validate(json!({ "type": "addRules", "list": { "id": "hook" }, "rules": [{ "kind": "domain", "value": "www.youtube.com" }] }))),
        "rejected"
    );
    assert_eq!(status(&validate(json!({ "type": "relock", "passId": "gone" }))), "rejected");
    assert_eq!(status(&validate(json!({ "type": "changeSetting", "edit": { "type": "pauseAll", "minutes": 1000 } }))), "rejected");
}

#[test]
fn creates_list_with_settings_and_rules() {
    let change = run(json!({
        "type": "createList", "name": "Evening",
        "edits": [{ "type": "setLimit", "key": "maxMinutesPerPass", "value": 0 }],
        "rules": [{ "kind": "domain", "value": "reddit.com" }, { "kind": "app", "value": "Slack" }]
    }))
    .unwrap();
    let created = list_of(&change, &change.list_id);
    assert_eq!(created.name, "Evening");
    assert_eq!(created.limits.max_minutes_per_pass, Some(0));
    let values: Vec<&str> = created.rules.iter().map(|r| r.value.as_str()).collect();
    assert_eq!(values, vec!["com.tinyspeck.slackmacgap", "reddit.com"]);
    assert!(change.summary.contains("Created list “Evening” blocking Slack and reddit.com; longest pass → no limit"), "{}", change.summary);
}

#[test]
fn notes_rules_already_there() {
    let change = run(json!({
        "type": "addRules", "list": { "name": "Morning" },
        "rules": [{ "kind": "domain", "value": "youtube.com" }, { "kind": "domain", "value": "x.com" }]
    }))
    .unwrap();
    assert_eq!(change.summary, "Added x.com to “Morning Hook” (already there: youtube.com).");
}

#[test]
fn removes_rule_by_value() {
    let change = run(json!({ "type": "removeRules", "list": { "id": "hook" }, "rules": [{ "value": "youtube" }] })).unwrap();
    assert_eq!(list_of(&change, "hook").rules.len(), 0);
}

#[test]
fn rule_edits_inside_edit_list() {
    let change = run(json!({
        "type": "editList", "list": "Weekend",
        "edits": [{ "type": "addRule", "kind": "app", "value": "Discord" }, { "type": "setMode", "mode": "reason" }]
    }))
    .unwrap();
    assert_eq!(change.summary, "Changed “Weekend”: added Discord, way through → write a reason.");
}

#[test]
fn explains_unknown_command() {
    assert!(parse_command(&json!({ "type": "nuke" })).unwrap_err().contains("Known commands"));
}

#[test]
fn changes_rule_in_place() {
    let change = run(json!({
        "type": "editList", "list": { "name": "Morning Hook" },
        "edits": [{ "type": "updateRule", "ruleId": "r1", "kind": "pattern", "value": "youtube.com/shorts*" }]
    }))
    .unwrap();
    assert_eq!(change.summary, "Changed “Morning Hook”: changed youtube.com to pattern “youtube.com/shorts*”.");
    assert_eq!(
        list_of(&change, "hook").rules,
        vec![BlockRule { id: "r1".into(), kind: Pattern, effect: None, value: "youtube.com/shorts*".into(), label: None }]
    );
}

#[test]
fn refuses_broken_pattern_and_missing_rule() {
    assert_eq!(
        status(&validate(json!({ "type": "editList", "list": { "id": "hook" }, "edits": [{ "type": "updateRule", "ruleId": "r1", "kind": "pattern", "value": "/youtube(/" }] }))),
        "rejected"
    );
    assert_eq!(
        status(&validate(json!({ "type": "editList", "list": { "id": "hook" }, "edits": [{ "type": "updateRule", "ruleId": "nope", "kind": "domain", "value": "x.com" }] }))),
        "rejected"
    );
    assert!(parse_command(&json!({ "type": "editList", "list": "Morning Hook", "edits": [{ "type": "updateRule", "ruleId": "r1", "kind": "pattern", "value": "*.youtube.com" }] })).is_ok());
}

#[test]
fn allow_rules() {
    let change = run(json!({ "type": "addRules", "list": { "name": "Morning Hook" }, "rules": [{ "kind": "domain", "value": "github.com", "effect": "allow" }] })).unwrap();
    assert_eq!(change.summary, "Added github.com (allowed) to “Morning Hook”.");
    assert_eq!(
        status(&validate(json!({ "type": "addRules", "list": { "id": "hook" }, "rules": [{ "kind": "app", "value": "Discord", "effect": "allow" }] }))),
        "rejected"
    );
    let change = run(json!({
        "type": "editList", "list": { "id": "hook" },
        "edits": [{ "type": "updateRule", "ruleId": "r1", "kind": "domain", "value": "youtube.com", "effect": "allow" }]
    }))
    .unwrap();
    assert_eq!(
        list_of(&change, "hook").rules,
        vec![BlockRule { id: "r1".into(), kind: Domain, effect: Some(RuleEffect::Allow), value: "youtube.com".into(), label: None }]
    );
}

#[test]
fn break_commands() {
    match validate(json!({ "type": "changeBreaks", "edit": { "type": "addDeferApp", "app": "slack" } })) {
        Validation::Resolved { break_edit, .. } => assert_eq!(
            break_edit,
            Some(BreakEdit::AddDeferApp { app: "com.tinyspeck.slackmacgap".into(), name: Some("Slack".into()) })
        ),
        other => panic!("{other:?}"),
    }
    assert_eq!(status(&validate(json!({ "type": "changeBreaks", "edit": { "type": "postponeBreak", "minutes": 0 } }))), "rejected");
    assert_eq!(
        status(&validate(json!({
            "type": "changeBreaks",
            "edit": { "type": "setBreakSchedule", "schedule": { "mode": "during", "windows": [{ "id": "w", "days": [1], "start": "25:00", "end": "26:00" }] } }
        }))),
        "rejected"
    );
    assert!(parse_command(&json!({ "type": "changeBreaks", "edit": { "type": "postponeBreak", "minutes": 5 } })).is_ok());
    assert!(parse_command(&json!({ "type": "changeBreaks", "edit": { "type": "skipBreak" } })).is_ok());
}

#[test]
fn executor_pause_writes_a_global_pass_and_relock_ends_it() {
    let config = config();
    let now = local(2026, 9, 23, 10, 0);
    let ctx = CommandContext { config: &config, grants: &[], installed_apps: None };
    let out = run_command(&json!({ "type": "changeSetting", "edit": { "type": "pauseAll", "minutes": 15 } }), Caller::User, &ctx, &now);
    let Effect::Grants(grants) = out.effect else { panic!("{:?}", out.effect) };
    assert_eq!(grants[0].kind, crate::passes::GrantKind::Global);
    assert_eq!(out.result, CommandResult::Applied { summary: "Paused blocking for 15 minutes.".into(), list_id: None });

    let ctx = CommandContext { config: &config, grants: &grants, installed_apps: None };
    let out = run_command(&json!({ "type": "relock", "passId": grants[0].id }), Caller::Assistant, &ctx, &now);
    assert!(matches!(out.result, CommandResult::Applied { ref summary, .. } if summary == "Relocked everything."));
    let Effect::Grants(ended) = out.effect else { panic!() };
    assert_eq!(ended[0].expires_at, crate::time::ms(&now));
}

#[test]
fn executor_reports_unchanged_and_refuses_agent_emergency_exit() {
    let config = config();
    let now = local(2026, 9, 23, 10, 0);
    let ctx = CommandContext { config: &config, grants: &[], installed_apps: None };
    let out = run_command(&json!({ "type": "changeSetting", "edit": { "type": "setBlocking", "enabled": true } }), Caller::User, &ctx, &now);
    assert_eq!(out.effect, Effect::None);
    let out = run_command(&json!({ "type": "setListEnabled", "list": "Weekend", "enabled": true }), Caller::User, &ctx, &now);
    assert_eq!(out.effect, Effect::None);
    assert!(matches!(out.result, CommandResult::Applied { ref summary, .. } if summary == "“Weekend” was already on."));
    let out = run_command(
        &json!({ "type": "changeBreaks", "edit": { "type": "emergencyExit", "phrase": "I need my screen back right now" } }),
        Caller::Assistant,
        &ctx,
        &now,
    );
    assert!(matches!(out.result, CommandResult::Rejected { .. }));
}

#[test]
fn result_json_matches_typescript() {
    let applied = serde_json::to_value(CommandResult::Applied { summary: "x".into(), list_id: None }).unwrap();
    assert_eq!(applied, json!({ "status": "applied", "summary": "x", "listId": null }));
    let ask = serde_json::to_value(CommandResult::NeedsClarification { question: "q".into(), candidates: vec![] }).unwrap();
    assert_eq!(ask, json!({ "status": "needsClarification", "question": "q", "candidates": [] }));
}
