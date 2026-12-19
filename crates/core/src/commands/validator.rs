//! Turns a command into something the executor can apply without judgement
//! calls. Input parsing only: resolving list, rule, and app names to ids, and
//! refusing input that a rule function would throw on or that could never work
//! (a schedule with no windows, a clashing list name). Every rule about what a
//! list *is* stays in `list` and `rules`, which run the same way for the screens.

use super::command::{Command, InstalledAppRef, ListRef, RuleRef, RuleSpec};
use super::label_match::{looks_like_bundle_id, match_by_label, Match};
use crate::breaks::{check_break_edit, BreakEdit};
use crate::json::js_round;
use crate::list::ListEdit;
use crate::model::{BlockList, RuleEffect, RuleKind};
use crate::passes::Grant;
use crate::rules::{find_rule, normalize_app_rule, normalize_rule_value};
use crate::schedule::{parse_time_of_day, Schedule, ScheduleMode, ScheduleWindow};
use crate::settings::{SettingEdit, MAX_PAUSE_MINUTES};
use crate::summaries::{describe_rule, join_words};

pub struct ValidationContext<'a> {
    pub lists: &'a [BlockList],
    /// Installed apps, or `None` when the command has no app names to resolve.
    pub installed_apps: Option<&'a [InstalledAppRef]>,
    /// Live passes, so a relock can only name one that exists.
    pub active_passes: &'a [Grant],
}

#[derive(Debug, Clone, PartialEq)]
pub enum Validation {
    Resolved {
        /// The list it targets; `None` for a create, which mints its own, and for settings.
        list_id: Option<String>,
        /// Edits with every name resolved; what the executor folds onto the list.
        edits: Vec<ListEdit>,
        /// Anything worth adding to the summary, like rules that were already there.
        note: String,
        /// A break change with every app name resolved, when it named one.
        break_edit: Option<BreakEdit>,
    },
    NeedsClarification { question: String, candidates: Vec<String> },
    Rejected { reason: String },
}

type Step<T> = Result<T, Validation>;

fn reject<T>(reason: impl Into<String>) -> Step<T> {
    Err(Validation::Rejected { reason: reason.into() })
}

fn ask<T>(question: impl Into<String>, candidates: Vec<String>) -> Step<T> {
    Err(Validation::NeedsClarification { question: question.into(), candidates })
}

fn resolved(list_id: Option<String>, edits: Vec<ListEdit>, note: String) -> Validation {
    Validation::Resolved { list_id, edits, note, break_edit: None }
}

// -- lists ------------------------------------------------------------------

pub fn resolve_list<'a>(r: &ListRef, lists: &'a [BlockList]) -> Step<&'a BlockList> {
    match r {
        ListRef::Id { id } => match lists.iter().find(|l| &l.id == id) {
            Some(list) => Ok(list),
            None => reject(format!("There is no list with id {id}.")),
        },
        ListRef::Name { name } => match match_by_label(name, lists, |l| l.name.clone()) {
            Match::One(list) => Ok(list),
            Match::Several(found) => {
                ask(format!("Which list did you mean by “{name}”?"), found.iter().map(|l| l.name.clone()).collect())
            }
            Match::None => ask(format!("There is no list called “{name}”."), lists.iter().map(|l| l.name.clone()).collect()),
        },
    }
}

/// List names must stay unique, or resolving one by name would become a guess.
fn check_name(name: &str, lists: &[BlockList], self_id: Option<&str>) -> Step<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return reject("A list needs a name.");
    }
    if let Some(clash) = lists.iter().find(|l| Some(l.id.as_str()) != self_id && l.name.to_lowercase() == trimmed.to_lowercase()) {
        return reject(format!("There is already a list called “{}”.", clash.name));
    }
    Ok(trimmed.to_string())
}

fn check_windows(windows: &[ScheduleWindow]) -> Step<()> {
    for w in windows {
        if w.days.is_empty() || w.days.iter().any(|d| !(0..=6).contains(d)) {
            return reject("A time window needs at least one day, from 0 (Sunday) to 6 (Saturday).");
        }
        for time in [&w.start, &w.end] {
            if parse_time_of_day(time).is_none() {
                return reject(format!("“{time}” is not a time of day. Use HH:MM, like 09:00."));
            }
        }
    }
    Ok(())
}

fn check_schedule(schedule: &Schedule) -> Step<()> {
    check_windows(&schedule.windows)?;
    if schedule.mode != ScheduleMode::Always && schedule.windows.is_empty() {
        return reject("A schedule other than “always” needs at least one time window.");
    }
    Ok(())
}

// -- rules ------------------------------------------------------------------

fn resolve_app(value: &str, label: Option<&str>, installed: Option<&[InstalledAppRef]>) -> Step<(String, String)> {
    let raw = value.trim();
    // The screen's app picker supplies both, and an explicit pair is taken at its word.
    if looks_like_bundle_id(raw) {
        if let Some(label) = label {
            return Ok((normalize_app_rule(raw).or_else(reject)?, label.to_string()));
        }
    }
    let apps = installed.unwrap_or(&[]);
    if looks_like_bundle_id(raw) {
        if let Some(found) = apps.iter().find(|a| a.bundle_id.to_lowercase() == raw.to_lowercase()) {
            return Ok((normalize_app_rule(&found.bundle_id).or_else(reject)?, found.name.clone()));
        }
        // If the app list couldn't be read at all, don't block the user on it.
        if apps.is_empty() {
            return Ok((normalize_app_rule(raw).or_else(reject)?, raw.to_string()));
        }
        return reject(format!("No installed app has the bundle id “{raw}”."));
    }
    match match_by_label(raw, apps, |a| a.name.clone()) {
        Match::One(app) => Ok((normalize_app_rule(&app.bundle_id).or_else(reject)?, app.name.clone())),
        Match::Several(found) => ask(format!("Which app did you mean by “{raw}”?"), found.iter().map(|a| a.name.clone()).collect()),
        Match::None => ask(format!("No installed app is called “{raw}”."), vec![]),
    }
}

/// An `addRule` edit, resolved: canonical value and label.
#[derive(Clone)]
struct AddRule {
    kind: RuleKind,
    value: String,
    label: Option<String>,
    effect: Option<RuleEffect>,
}

impl AddRule {
    fn edit(self) -> ListEdit {
        ListEdit::AddRule { kind: self.kind, value: self.value, label: self.label, effect: self.effect }
    }
}

/// Resolves an app name, or refuses input that can't be a rule of its kind.
fn resolve_rule(spec: &RuleSpec, installed: Option<&[InstalledAppRef]>) -> Step<AddRule> {
    if spec.kind == RuleKind::App {
        // Nothing on a list blocks every app, so an allowed app would change nothing.
        if spec.effect == Some(RuleEffect::Allow) {
            return reject("Apps can only be blocked. No rule blocks every app, so allowing one would change nothing.");
        }
        let (value, label) = resolve_app(&spec.value, spec.label.as_deref(), installed)?;
        return Ok(AddRule { kind: RuleKind::App, value, label: Some(label), effect: None });
    }
    let value = normalize_rule_value(spec.kind, &spec.value).or_else(reject)?;
    Ok(AddRule { kind: spec.kind, value, label: spec.label.clone(), effect: spec.effect })
}

fn resolve_rules(specs: &[RuleSpec], installed: Option<&[InstalledAppRef]>) -> Step<Vec<AddRule>> {
    specs.iter().map(|s| resolve_rule(s, installed)).collect()
}

fn resolve_rule_refs(refs: &[RuleRef], list: &BlockList) -> Step<Vec<String>> {
    let mut ids: Vec<String> = vec![];
    for r in refs {
        match r {
            RuleRef::Id { id } => {
                if !list.rules.iter().any(|rule| &rule.id == id) {
                    return reject(format!("“{}” has no rule with id {id}.", list.name));
                }
                ids.push(id.clone());
            }
            RuleRef::Value { value } => {
                let query = value.trim().to_lowercase();
                let exact: Vec<_> = list.rules.iter().filter(|rule| rule.value == query).collect();
                let found = if exact.len() == 1 {
                    Match::One(exact[0])
                } else {
                    match_by_label(value, &list.rules, |rule| rule.label.clone().unwrap_or_else(|| rule.value.clone()))
                };
                match found {
                    Match::One(rule) => ids.push(rule.id.clone()),
                    Match::Several(found) => {
                        return ask(format!("Which rule did you mean by “{value}”?"), found.iter().map(|r| describe_rule(r)).collect())
                    }
                    Match::None => {
                        return ask(format!("“{value}” isn't in “{}”.", list.name), list.rules.iter().map(describe_rule).collect())
                    }
                }
            }
        }
    }
    let mut unique = vec![];
    for id in ids {
        if !unique.contains(&id) {
            unique.push(id);
        }
    }
    Ok(unique)
}

/// Checks and resolves caller-supplied edits. `list` is `None` for a list not yet created.
fn check_edits(edits: &[ListEdit], list: Option<&BlockList>, lists: &[BlockList], installed: Option<&[InstalledAppRef]>) -> Step<Vec<ListEdit>> {
    let mut out = vec![];
    for edit in edits {
        match edit {
            ListEdit::SetName { name } => {
                out.push(ListEdit::SetName { name: check_name(name, lists, list.map(|l| l.id.as_str()))? });
            }
            ListEdit::SetSchedule { schedule } => {
                check_schedule(schedule)?;
                out.push(edit.clone());
            }
            ListEdit::AddRule { kind, value, label, effect } => {
                let spec = RuleSpec { kind: *kind, value: value.clone(), label: label.clone(), effect: *effect };
                out.push(resolve_rule(&spec, installed)?.edit());
            }
            ListEdit::UpdateRule { rule_id, kind, value, label, effect } => {
                let Some((list, current)) = list.and_then(|l| l.rules.iter().find(|r| &r.id == rule_id).map(|r| (l, r))) else {
                    return reject(format!("There is no rule with id {rule_id} to change."));
                };
                let spec = RuleSpec { kind: *kind, value: value.clone(), label: label.clone(), effect: *effect };
                let rule = resolve_rule(&spec, installed)?;
                if let Some(clash) = list.rules.iter().find(|e| e.id != current.id && e.kind == rule.kind && e.value == rule.value) {
                    return reject(format!("{} is already in “{}”.", describe_rule(clash), list.name));
                }
                out.push(ListEdit::UpdateRule {
                    rule_id: current.id.clone(),
                    kind: rule.kind,
                    value: rule.value,
                    label: rule.label,
                    effect: rule.effect,
                });
            }
            ListEdit::RemoveRule { rule_id } => {
                if !list.is_some_and(|l| l.rules.iter().any(|r| &r.id == rule_id)) {
                    return reject(format!("There is no rule with id {rule_id} to remove."));
                }
                out.push(edit.clone());
            }
            _ => out.push(edit.clone()),
        }
    }
    Ok(out)
}

// -- settings ---------------------------------------------------------------

fn check_setting(edit: &SettingEdit) -> Step<()> {
    match edit {
        SettingEdit::PauseAll { minutes, .. } => {
            let m = js_round(*minutes);
            if !(1..=MAX_PAUSE_MINUTES).contains(&m) {
                return reject(format!("Pause for between 1 and {MAX_PAUSE_MINUTES} minutes."));
            }
            Ok(())
        }
        SettingEdit::SetAlwaysBlockedWindows { windows } => check_windows(windows),
        _ => Ok(()),
    }
}

// -- commands ---------------------------------------------------------------

/// Whether validating this command needs the installed-app list loaded first.
pub fn needs_installed_apps(command: &Command) -> bool {
    if let Command::ChangeBreaks { edit: BreakEdit::AddDeferApp { app, name } } = command {
        return !(looks_like_bundle_id(app) && name.is_some());
    }
    let needs = |kind: RuleKind, value: &str, label: &Option<String>| {
        kind == RuleKind::App && !(looks_like_bundle_id(value) && label.is_some())
    };
    let from_edits = |edits: &[ListEdit]| {
        edits.iter().any(|e| match e {
            ListEdit::AddRule { kind, value, label, .. } | ListEdit::UpdateRule { kind, value, label, .. } => needs(*kind, value, label),
            _ => false,
        })
    };
    match command {
        Command::CreateList { edits, rules, .. } => from_edits(edits) || rules.iter().any(|s| needs(s.kind, &s.value, &s.label)),
        Command::EditList { edits, .. } => from_edits(edits),
        Command::AddRules { rules, .. } => rules.iter().any(|s| needs(s.kind, &s.value, &s.label)),
        _ => false,
    }
}

fn flatten(step: Step<Validation>) -> Validation {
    step.unwrap_or_else(|failure| failure)
}

pub fn validate_command(command: &Command, context: &ValidationContext) -> Validation {
    let lists = context.lists;
    let installed = context.installed_apps;
    flatten((|| -> Step<Validation> {
        Ok(match command {
            Command::CreateList { name, edits, rules } => {
                let name = check_name(name, lists, None)?;
                let mut out = vec![ListEdit::SetName { name }];
                out.extend(check_edits(edits, None, lists, installed)?);
                out.extend(resolve_rules(rules, installed)?.into_iter().map(AddRule::edit));
                resolved(None, out, String::new())
            }
            Command::EditList { list, edits } => {
                let list = resolve_list(list, lists)?;
                resolved(Some(list.id.clone()), check_edits(edits, Some(list), lists, installed)?, String::new())
            }
            Command::AddRules { list, rules } => {
                let list = resolve_list(list, lists)?;
                let rules = resolve_rules(rules, installed)?;
                let existing = |r: &AddRule| find_rule(&list.rules, r.kind, &r.value).cloned();
                let fresh: Vec<AddRule> = rules.iter().filter(|r| existing(r).is_none()).cloned().collect();
                // Described as they are on the list, so "already there" says whether it blocks or allows.
                let skipped: Vec<_> = rules.iter().filter_map(existing).collect();
                if fresh.is_empty() {
                    return reject(if skipped.len() == 1 {
                        format!("{} is already in “{}”. Edit that rule to change it.", describe_rule(&skipped[0]), list.name)
                    } else {
                        format!("All of those are already in “{}”.", list.name)
                    });
                }
                let note = if skipped.is_empty() {
                    String::new()
                } else {
                    let words: Vec<String> = skipped.iter().map(describe_rule).collect();
                    format!(" (already there: {})", join_words(&words))
                };
                resolved(Some(list.id.clone()), fresh.into_iter().map(AddRule::edit).collect(), note)
            }
            Command::RemoveRules { list, rules } => {
                let list = resolve_list(list, lists)?;
                let ids = resolve_rule_refs(rules, list)?;
                resolved(Some(list.id.clone()), ids.into_iter().map(|rule_id| ListEdit::RemoveRule { rule_id }).collect(), String::new())
            }
            Command::DeleteList { list } | Command::SetListEnabled { list, .. } => {
                resolved(Some(resolve_list(list, lists)?.id.clone()), vec![], String::new())
            }
            Command::ChangeSetting { edit } => {
                check_setting(edit)?;
                resolved(None, vec![], String::new())
            }
            Command::ChangeBreaks { edit } => {
                if let Some(problem) = check_break_edit(edit) {
                    return reject(problem);
                }
                if let BreakEdit::SetBreakSchedule { schedule } = edit {
                    check_schedule(schedule)?;
                }
                if let BreakEdit::AddDeferApp { app, name } = edit {
                    let (value, label) = resolve_app(app, name.as_deref(), installed)?;
                    return Ok(Validation::Resolved {
                        list_id: None,
                        edits: vec![],
                        note: String::new(),
                        break_edit: Some(BreakEdit::AddDeferApp { app: value, name: Some(label) }),
                    });
                }
                resolved(None, vec![], String::new())
            }
            Command::Relock { pass_id } => {
                let Some(pass) = context.active_passes.iter().find(|g| &g.id == pass_id) else {
                    return reject("That pass has already ended.");
                };
                resolved((!pass.list_id.is_empty()).then(|| pass.list_id.clone()), vec![], String::new())
            }
        })
    })())
}
