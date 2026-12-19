//! Turns untyped JSON — from IPC, or from a model's tool call — into a typed
//! `Command`, or a plain-English reason it can't be one. Shape only: whether a
//! list exists, a name is ambiguous, or a time window makes sense is the
//! validator's call.

use serde_json::{Map, Value};

use super::command::{Command, ListRef, RuleRef, RuleSpec, COMMAND_TYPES};
use crate::breaks::{BreakEdit, BreakKind, DeferApp, DeferSignal, SkipMode};
use crate::list::ListEdit;
use crate::model::{InterventionMode, LimitKey, PassScope, RuleEffect, RuleKind};
use crate::schedule::{Schedule, ScheduleMode, ScheduleWindow};
use crate::settings::SettingEdit;

type Parsed<T> = Result<T, String>;

fn obj<'a>(value: &'a Value, message: &str) -> Parsed<&'a Map<String, Value>> {
    value.as_object().ok_or_else(|| message.to_string())
}

fn get<'a>(map: &'a Map<String, Value>, key: &str) -> &'a Value {
    map.get(key).unwrap_or(&Value::Null)
}

fn text(value: &Value, what: &str) -> Parsed<String> {
    match value.as_str() {
        Some(s) if !s.trim().is_empty() => Ok(s.to_string()),
        _ => Err(format!("{what} is required.")),
    }
}

/// Text that may be empty — clearing instructions is a real change.
fn any_text(value: &Value, what: &str) -> Parsed<String> {
    value.as_str().map(str::to_string).ok_or_else(|| format!("{what} must be text."))
}

fn flag(value: &Value, what: &str) -> Parsed<bool> {
    value.as_bool().ok_or_else(|| format!("{what} must be true or false."))
}

fn finite(value: &Value, what: &str) -> Parsed<f64> {
    value.as_f64().filter(|n| n.is_finite()).ok_or_else(|| format!("{what} must be a number."))
}

fn mode(value: &Value) -> Parsed<InterventionMode> {
    value.as_str().and_then(InterventionMode::parse).ok_or_else(|| {
        let all: Vec<&str> = InterventionMode::ALL.iter().map(|m| m.as_str()).collect();
        format!("A mode must be one of {}.", all.join(", "))
    })
}

fn limit_key(value: &Value) -> Parsed<LimitKey> {
    value.as_str().and_then(LimitKey::parse).ok_or_else(|| {
        let all: Vec<&str> = LimitKey::ALL.iter().map(|k| k.as_str()).collect();
        format!("A limit key must be one of {}.", all.join(", "))
    })
}

fn rule_kind(value: &Value) -> Parsed<RuleKind> {
    value.as_str().and_then(RuleKind::parse).ok_or_else(|| {
        let all: Vec<&str> = RuleKind::ALL.iter().map(|k| k.as_str()).collect();
        format!("A rule's kind must be one of {}.", all.join(", "))
    })
}

fn list_ref(value: &Value) -> Parsed<ListRef> {
    // A bare string is the friendliest way to name a list, so accept it.
    if let Some(s) = value.as_str().filter(|s| !s.trim().is_empty()) {
        return Ok(ListRef::Name { name: s.into() });
    }
    if let Some(map) = value.as_object() {
        if let Some(id) = map.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            return Ok(ListRef::Id { id: id.into() });
        }
        if let Some(name) = map.get("name").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
            return Ok(ListRef::Name { name: name.into() });
        }
    }
    Err("Say which list: its id or its name.".into())
}

fn rule_spec(value: &Value) -> Parsed<RuleSpec> {
    let map = obj(value, "Each rule needs a kind and a value.")?;
    let kind = rule_kind(get(map, "kind"))?;
    let value_text = text(get(map, "value"), "A rule's value")?;
    let label = map.get("label").and_then(Value::as_str).map(str::trim).filter(|l| !l.is_empty()).map(str::to_string);
    let effect = match map.get("effect") {
        None => None,
        Some(e) => Some(e.as_str().and_then(RuleEffect::parse).ok_or("A rule's effect must be one of block, allow.")?),
    };
    Ok(RuleSpec { kind, value: value_text, label, effect })
}

fn rule_ref(value: &Value) -> Parsed<RuleRef> {
    if let Some(s) = value.as_str().filter(|s| !s.trim().is_empty()) {
        return Ok(RuleRef::Value { value: s.into() });
    }
    if let Some(map) = value.as_object() {
        if let Some(id) = map.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            return Ok(RuleRef::Id { id: id.into() });
        }
        if let Some(v) = map.get("value").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
            return Ok(RuleRef::Value { value: v.into() });
        }
    }
    Err("Say which rule: its id or its value.".into())
}

fn schedule_window(value: &Value) -> Parsed<ScheduleWindow> {
    let map = obj(value, "A time window needs days, a start, and an end.")?;
    Ok(ScheduleWindow {
        id: map.get("id").and_then(Value::as_str).unwrap_or("").into(),
        days: map
            .get("days")
            .and_then(Value::as_array)
            .map(|days| days.iter().filter_map(Value::as_f64).map(day_value).collect())
            .unwrap_or_default(),
        start: map.get("start").and_then(Value::as_str).unwrap_or("").into(),
        end: map.get("end").and_then(Value::as_str).unwrap_or("").into(),
    })
}

/// A non-integer day is kept out of range so the validator refuses it.
fn day_value(day: f64) -> i64 {
    if day.fract() == 0.0 { day as i64 } else { -1 }
}

fn schedule(value: &Value) -> Parsed<Schedule> {
    let map = obj(value, "A schedule needs a mode.")?;
    let mode = match map.get("mode").and_then(Value::as_str) {
        Some("always") => ScheduleMode::Always,
        Some("during") => ScheduleMode::During,
        Some("outside") => ScheduleMode::Outside,
        _ => return Err("A schedule's mode must be always, during, or outside.".into()),
    };
    let windows = match map.get("windows").and_then(Value::as_array) {
        Some(ws) => ws.iter().map(schedule_window).collect::<Parsed<Vec<_>>>()?,
        None => vec![],
    };
    Ok(Schedule { mode, windows })
}

fn type_of(map: &Map<String, Value>) -> String {
    match map.get("type") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => "undefined".into(),
        Some(other) => other.to_string(),
    }
}

fn list_edit(value: &Value) -> Parsed<ListEdit> {
    let map = obj(value, "Each edit needs a type.")?;
    Ok(match type_of(map).as_str() {
        "setName" => ListEdit::SetName { name: text(get(map, "name"), "A list name")? },
        "setMode" => ListEdit::SetMode { mode: mode(get(map, "mode"))? },
        "setSchedule" => ListEdit::SetSchedule { schedule: schedule(get(map, "schedule"))? },
        "setInstructions" => ListEdit::SetInstructions { instructions: any_text(get(map, "instructions"), "Instructions")? },
        "setPassScope" => ListEdit::SetPassScope {
            scope: get(map, "scope")
                .as_str()
                .and_then(PassScope::parse)
                .ok_or("A pass scope must be entry or list.")?,
        },
        "setLimit" => ListEdit::SetLimit {
            key: limit_key(get(map, "key"))?,
            value: match map.get("value") {
                Some(Value::Null) => None,
                other => Some(finite(other.unwrap_or(&Value::Null), "A limit (or null for the default)")?),
            },
        },
        "addRule" => {
            let spec = rule_spec(value)?;
            ListEdit::AddRule { kind: spec.kind, value: spec.value, label: spec.label, effect: spec.effect }
        }
        "updateRule" => {
            let rule_id = text(get(map, "ruleId"), "A rule id")?;
            let spec = rule_spec(value)?;
            ListEdit::UpdateRule { rule_id, kind: spec.kind, value: spec.value, label: spec.label, effect: spec.effect }
        }
        "removeRule" => ListEdit::RemoveRule { rule_id: text(get(map, "ruleId"), "A rule id")? },
        other => return Err(format!("Unknown edit \"{other}\".")),
    })
}

fn setting_edit(value: &Value) -> Parsed<SettingEdit> {
    let map = obj(value, "A setting change needs a type.")?;
    Ok(match type_of(map).as_str() {
        "setBlocking" => SettingEdit::SetBlocking { enabled: flag(get(map, "enabled"), "Blocking")? },
        "setSystemProxy" => SettingEdit::SetSystemProxy { enabled: flag(get(map, "enabled"), "The system proxy")? },
        "pauseAll" => SettingEdit::PauseAll {
            minutes: finite(get(map, "minutes"), "A pause's minutes")?,
            reason: map.get("reason").and_then(Value::as_str).map(str::to_string),
        },
        "resumeBlocking" => SettingEdit::ResumeBlocking,
        "setAlwaysBlockedWindows" => {
            let windows = map.get("windows").and_then(Value::as_array).ok_or("setAlwaysBlockedWindows needs a list of windows.")?;
            SettingEdit::SetAlwaysBlockedWindows { windows: windows.iter().map(schedule_window).collect::<Parsed<_>>()? }
        }
        "setDefaultMode" => SettingEdit::SetDefaultMode { mode: mode(get(map, "mode"))? },
        "setDefaultLimit" => SettingEdit::SetDefaultLimit {
            key: limit_key(get(map, "key"))?,
            value: finite(get(map, "value"), "A default limit")?,
        },
        "setHeadsUpMinutes" => SettingEdit::SetHeadsUpMinutes { minutes: finite(get(map, "minutes"), "Heads-up minutes")? },
        "setHouseRules" => SettingEdit::SetHouseRules { text: any_text(get(map, "text"), "House rules")? },
        "setExtraInstructions" => SettingEdit::SetExtraInstructions { text: any_text(get(map, "text"), "Instructions")? },
        "setBlockPage" => SettingEdit::SetBlockPage {
            title: map.get("title").and_then(Value::as_str).map(str::to_string),
            message: map.get("message").and_then(Value::as_str).map(str::to_string),
        },
        other => return Err(format!("Unknown setting \"{other}\".")),
    })
}

fn one_of<T>(value: &Value, parse: impl Fn(&str) -> Option<T>, all: &[&str], what: &str) -> Parsed<T> {
    value.as_str().and_then(parse).ok_or_else(|| format!("{what} must be one of {}.", all.join(", ")))
}

fn opt_finite(map: &Map<String, Value>, key: &str) -> Parsed<Option<f64>> {
    match map.get(key) {
        None => Ok(None),
        Some(v) => finite(v, key).map(Some),
    }
}

fn break_edit(value: &Value) -> Parsed<BreakEdit> {
    let map = obj(value, "A break change needs a type.")?;
    let kind = || one_of(get(map, "kind"), BreakKind::parse, &["eye", "long"], "A break kind");
    Ok(match type_of(map).as_str() {
        "setBreaksEnabled" => BreakEdit::SetBreaksEnabled { enabled: flag(get(map, "enabled"), "Breaks")? },
        "setBreakTiming" => BreakEdit::SetBreakTiming {
            kind: kind()?,
            enabled: match map.get("enabled") {
                None => None,
                Some(v) => Some(flag(v, "enabled")?),
            },
            every_minutes: opt_finite(map, "everyMinutes")?,
            duration_seconds: opt_finite(map, "durationSeconds")?,
        },
        "setBreakSchedule" => BreakEdit::SetBreakSchedule { schedule: schedule(get(map, "schedule"))? },
        "setDeferSignal" => BreakEdit::SetDeferSignal {
            signal: one_of(get(map, "signal"), DeferSignal::parse, &["away", "video", "call", "focus", "apps"], "A signal")?,
            enabled: flag(get(map, "enabled"), "enabled")?,
        },
        "setDeferApps" => {
            let apps = map.get("apps").and_then(Value::as_array).ok_or("setDeferApps needs a list of apps.")?;
            BreakEdit::SetDeferApps {
                apps: apps
                    .iter()
                    .map(|app| {
                        let m = obj(app, "Each app needs a bundleId and a name.")?;
                        Ok(DeferApp { bundle_id: text(get(m, "bundleId"), "A bundle id")?, name: text(get(m, "name"), "An app name")? })
                    })
                    .collect::<Parsed<_>>()?,
            }
        }
        "addDeferApp" => BreakEdit::AddDeferApp {
            app: text(get(map, "app"), "An app name or bundle id")?,
            name: map.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()).map(str::to_string),
        },
        "removeDeferApp" => BreakEdit::RemoveDeferApp { app: text(get(map, "app"), "An app name or bundle id")? },
        "postponeBreak" => BreakEdit::PostponeBreak { minutes: finite(get(map, "minutes"), "A postpone's minutes")? },
        "skipBreak" => BreakEdit::SkipBreak,
        "emergencyExit" => BreakEdit::EmergencyExit { phrase: any_text(get(map, "phrase"), "The sentence")? },
        "setEmergencyExit" => BreakEdit::SetEmergencyExit {
            per_day: opt_finite(map, "perDay")?,
            pause_minutes: opt_finite(map, "pauseMinutes")?,
        },
        "setSkipMode" => BreakEdit::SetSkipMode {
            mode: one_of(get(map, "mode"), SkipMode::parse, &["gentle", "balanced", "strict", "negotiate"], "A skip mode")?,
        },
        "setBreakInstructions" => BreakEdit::SetBreakInstructions { instructions: any_text(get(map, "instructions"), "Instructions")? },
        "setSoftEye" => BreakEdit::SetSoftEye { enabled: flag(get(map, "enabled"), "enabled")? },
        "setBreakWarning" => BreakEdit::SetBreakWarning { kind: kind()?, seconds: finite(get(map, "seconds"), "Warning seconds")? },
        "setAwayAfter" => BreakEdit::SetAwayAfter { seconds: finite(get(map, "seconds"), "Away-after seconds")? },
        "setHideFromScreenSharing" => BreakEdit::SetHideFromScreenSharing { enabled: flag(get(map, "enabled"), "enabled")? },
        "pauseBreaks" => BreakEdit::PauseBreaks { minutes: finite(get(map, "minutes"), "A pause's minutes")? },
        "resumeBreaks" => BreakEdit::ResumeBreaks,
        "takeBreakNow" => BreakEdit::TakeBreakNow { kind: kind()? },
        other => return Err(format!("Unknown break change \"{other}\".")),
    })
}

fn list_of<T>(value: &Value, parse: impl Fn(&Value) -> Parsed<T>, what: &str) -> Parsed<Vec<T>> {
    match value.as_array() {
        Some(items) if !items.is_empty() => items.iter().map(parse).collect(),
        _ => Err(format!("{what} needs at least one entry.")),
    }
}

pub fn parse_command(raw: &Value) -> Parsed<Command> {
    let map = obj(raw, "A command must be an object with a type.")?;
    Ok(match type_of(map).as_str() {
        "createList" => Command::CreateList {
            name: text(get(map, "name"), "A list name")?,
            edits: match map.get("edits") {
                None => vec![],
                Some(v) => list_of(v, list_edit, "edits")?,
            },
            rules: match map.get("rules") {
                None => vec![],
                Some(v) => list_of(v, rule_spec, "rules")?,
            },
        },
        "editList" => Command::EditList {
            list: list_ref(get(map, "list"))?,
            edits: match map.get("edits").and_then(Value::as_array) {
                Some(edits) => edits.iter().map(list_edit).collect::<Parsed<_>>()?,
                None => return Err("editList needs edits.".into()),
            },
        },
        "addRules" => Command::AddRules { list: list_ref(get(map, "list"))?, rules: list_of(get(map, "rules"), rule_spec, "addRules")? },
        "removeRules" => Command::RemoveRules { list: list_ref(get(map, "list"))?, rules: list_of(get(map, "rules"), rule_ref, "removeRules")? },
        "deleteList" => Command::DeleteList { list: list_ref(get(map, "list"))? },
        "setListEnabled" => Command::SetListEnabled { list: list_ref(get(map, "list"))?, enabled: flag(get(map, "enabled"), "enabled")? },
        "changeSetting" => Command::ChangeSetting { edit: setting_edit(get(map, "edit"))? },
        "changeBreaks" => Command::ChangeBreaks { edit: break_edit(get(map, "edit"))? },
        "relock" => Command::Relock { pass_id: text(get(map, "passId"), "A pass id")? },
        other => return Err(format!("Unknown command \"{other}\". Known commands: {}.", COMMAND_TYPES.join(", "))),
    })
}
