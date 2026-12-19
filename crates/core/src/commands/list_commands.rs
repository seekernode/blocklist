//! Applies a validated list command to the config and says what happened.
//! Folds edits through the one reducer, so the result is exactly what the list
//! screen would have produced.

use super::command::Command;
use super::validator::Validation;
use crate::list::{apply_list_edits, new_list, ListEdit};
use crate::model::{BlockList, BlocklistConfig, BlockRule};
use crate::summaries::{describe_list_edit, describe_rule, join_words};

pub struct ListChange {
    pub config: BlocklistConfig,
    pub list_id: String,
    pub summary: String,
}

fn replace_list(config: &BlocklistConfig, next: BlockList) -> BlocklistConfig {
    let lists = config.lists.iter().map(|l| if l.id == next.id { next.clone() } else { l.clone() }).collect();
    BlocklistConfig { lists, ..config.clone() }
}

fn find_list<'a>(config: &'a BlocklistConfig, id: Option<&str>) -> Result<&'a BlockList, String> {
    config.lists.iter().find(|l| Some(l.id.as_str()) == id).ok_or_else(|| "That list no longer exists.".into())
}

/// Rules in `a` that are not in `b`.
fn difference(a: &BlockList, b: &BlockList) -> Vec<BlockRule> {
    a.rules.iter().filter(|r| !b.rules.iter().any(|o| o.id == r.id)).cloned().collect()
}

/// `command` must be a list command (not a setting, break change, or relock).
pub fn apply_list_command(
    config: &BlocklistConfig,
    command: &Command,
    resolved: &Validation,
    make_id: &mut dyn FnMut() -> String,
) -> Result<ListChange, String> {
    let Validation::Resolved { list_id, edits, note, .. } = resolved else {
        return Err("The command was not resolved.".into());
    };
    let list_id = list_id.as_deref();
    match command {
        Command::CreateList { .. } => {
            let base = new_list("", config.policy.default_mode, make_id);
            let outcome = apply_list_edits(&base, edits, make_id)?;
            let settings: Vec<String> = outcome
                .changed
                .iter()
                .filter(|(e, _)| !matches!(e, ListEdit::SetName { .. } | ListEdit::AddRule { .. }))
                .map(|(e, before)| describe_list_edit(e, before))
                .collect();
            let list = outcome.list;
            let rules: Vec<String> = list.rules.iter().map(describe_rule).collect();
            let summary = format!(
                "Created list “{}”{}{}.",
                list.name,
                if rules.is_empty() { String::new() } else { format!(" blocking {}", join_words(&rules)) },
                if settings.is_empty() { String::new() } else { format!("; {}", settings.join(", ")) },
            );
            let id = list.id.clone();
            let mut lists = config.lists.clone();
            lists.push(list);
            Ok(ListChange { config: BlocklistConfig { lists, ..config.clone() }, list_id: id, summary })
        }
        Command::EditList { .. } => {
            let before = find_list(config, list_id)?;
            let outcome = apply_list_edits(before, edits, make_id)?;
            let phrases: Vec<String> = outcome.changed.iter().map(|(e, b)| describe_list_edit(e, b)).collect();
            let summary = if phrases.is_empty() {
                format!("No changes to “{}”.", before.name)
            } else {
                format!("Changed “{}”: {}.", outcome.list.name, phrases.join(", "))
            };
            let id = outcome.list.id.clone();
            Ok(ListChange { config: replace_list(config, outcome.list), list_id: id, summary })
        }
        Command::AddRules { .. } | Command::RemoveRules { .. } => {
            let before = find_list(config, list_id)?;
            let list = apply_list_edits(before, edits, make_id)?.list;
            let summary = if matches!(command, Command::AddRules { .. }) {
                let added: Vec<String> = difference(&list, before).iter().map(describe_rule).collect();
                format!("Added {} to “{}”{note}.", join_words(&added), list.name)
            } else {
                let removed: Vec<String> = difference(before, &list).iter().map(describe_rule).collect();
                format!("Removed {} from “{}”.", join_words(&removed), list.name)
            };
            let id = list.id.clone();
            Ok(ListChange { config: replace_list(config, list), list_id: id, summary })
        }
        Command::DeleteList { .. } => {
            let list = find_list(config, list_id)?;
            Ok(ListChange {
                config: BlocklistConfig { lists: config.lists.iter().filter(|l| l.id != list.id).cloned().collect(), ..config.clone() },
                list_id: list.id.clone(),
                summary: format!("Deleted list “{}”.", list.name),
            })
        }
        Command::SetListEnabled { enabled, .. } => {
            let list = find_list(config, list_id)?;
            let state = if *enabled { "on" } else { "off" };
            let summary = if list.enabled == *enabled {
                format!("“{}” was already {state}.", list.name)
            } else {
                format!("Turned “{}” {state}.", list.name)
            };
            Ok(ListChange {
                config: replace_list(config, BlockList { enabled: *enabled, ..list.clone() }),
                list_id: list.id.clone(),
                summary,
            })
        }
        _ => Err("Not a list command.".into()),
    }
}
