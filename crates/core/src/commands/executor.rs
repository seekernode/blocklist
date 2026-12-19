//! Runs a command against the in-memory state. The app holds the stores, serialises commands, persists the
//! `Effect`, broadcasts and logs. List changes go through the same reducer the
//! list screen's edits always did, setting changes through the one settings
//! reducer, so an agent can do exactly what the screens can and nothing more.

use serde_json::Value;

use super::command::{Caller, Command, CommandResult, InstalledAppRef};
use super::list_commands::apply_list_command;
use super::outside::outside_refusal;
use super::parser::parse_command;
use super::validator::{needs_installed_apps, validate_command, Validation, ValidationContext};
use crate::breaks::BreakEdit;
use crate::ids::new_id;
use crate::json::js_round;
use crate::model::BlocklistConfig;
use crate::passes::{active_grants, append_grant, end_grants, new_grant, Grant, GrantKind, GrantSource, NewGrant};
use crate::settings::{apply_setting_edit, describe_setting_edit, SettingEdit};
use crate::time::{ms, Now};

pub struct CommandContext<'a> {
    pub config: &'a BlocklistConfig,
    pub grants: &'a [Grant],
    /// Installed apps; load them only when `needs_installed_apps` says so.
    pub installed_apps: Option<&'a [InstalledAppRef]>,
}

/// What the app must persist or do once a command is applied.
#[derive(Debug, Clone, PartialEq)]
pub enum Effect {
    /// Nothing changed: don't save, broadcast or log.
    None,
    /// Save `blocklist.json`. A `SettingEdit` that turns blocking or the system
    /// proxy on or off must reach the machine first; if that fails (the
    /// password prompt cancelled), don't save.
    Config(BlocklistConfig),
    /// Save `grants.json` (pause, resume, relock).
    Grants(Vec<Grant>),
    /// Hand to the break runtime, which owns the clock and `breaks.json`. The
    /// summary is final only once the runtime accepts it; it may refuse.
    Breaks(BreakEdit),
}

#[derive(Debug, Clone, PartialEq)]
pub struct CommandOutcome {
    pub command: Option<Command>,
    pub result: CommandResult,
    pub effect: Effect,
}

fn not_applied(result: CommandResult) -> CommandOutcome {
    CommandOutcome { command: None, result, effect: Effect::None }
}

fn from_validation(validation: Validation) -> CommandResult {
    match validation {
        Validation::NeedsClarification { question, candidates } => CommandResult::NeedsClarification { question, candidates },
        Validation::Rejected { reason } => CommandResult::Rejected { reason },
        Validation::Resolved { .. } => CommandResult::Rejected { reason: "Unexpected validation state.".into() },
    }
}

/// For input that arrives as JSON: IPC, or a model's tool call.
pub fn needs_installed_apps_raw(raw: &Value) -> bool {
    parse_command(raw).map(|c| needs_installed_apps(&c)).unwrap_or(false)
}

pub fn run_command(raw: &Value, caller: Caller, context: &CommandContext, now: &Now) -> CommandOutcome {
    match parse_command(raw) {
        Ok(command) => execute_command(command, caller, context, now),
        Err(reason) => not_applied(CommandResult::Rejected { reason }),
    }
}

pub fn execute_command(command: Command, caller: Caller, context: &CommandContext, now: &Now) -> CommandOutcome {
    let now_ms = ms(now);
    let live = active_grants(context.grants, now_ms);
    let validation = validate_command(
        &command,
        &ValidationContext { lists: &context.config.lists, installed_apps: context.installed_apps, active_passes: &live },
    );
    let Validation::Resolved { list_id, edits, break_edit, .. } = &validation else {
        return not_applied(from_validation(validation));
    };
    if caller == Caller::Outside {
        if let Some(reason) = outside_refusal(&command, edits, list_id.as_deref(), context.config) {
            return not_applied(CommandResult::Rejected { reason });
        }
    }
    if caller != Caller::User && matches!(command, Command::ChangeBreaks { edit: BreakEdit::EmergencyExit { .. } }) {
        return not_applied(CommandResult::Rejected {
            reason: "Only the user can take an emergency exit, from the break screen.".into(),
        });
    }

    let applied = |summary: String, list_id: Option<String>, effect: Effect, command: Command| CommandOutcome {
        command: Some(command),
        result: CommandResult::Applied { summary, list_id },
        effect,
    };

    match &command {
        Command::ChangeSetting { edit } => {
            let summary = describe_setting_edit(edit);
            let effect = match edit {
                SettingEdit::PauseAll { minutes, reason } => {
                    let grant = new_grant(
                        &NewGrant {
                            kind: GrantKind::Global,
                            target: String::new(),
                            label: "Everything".into(),
                            source: GrantSource::Pause,
                            reason: reason.as_deref().map(str::trim).unwrap_or("").into(),
                            verdict: String::new(),
                            minutes: js_round(*minutes) as f64,
                            list_id: None,
                            companion: None,
                        },
                        now_ms,
                    );
                    Effect::Grants(append_grant(context.grants, grant, now_ms))
                }
                SettingEdit::ResumeBlocking => {
                    Effect::Grants(end_grants(context.grants, now_ms, |g| g.kind == GrantKind::Global))
                }
                _ => {
                    let next = apply_setting_edit(context.config, edit);
                    if &next == context.config {
                        Effect::None
                    } else {
                        Effect::Config(next)
                    }
                }
            };
            applied(summary, None, effect, command.clone())
        }
        Command::Relock { pass_id } => {
            let Some(pass) = live.iter().find(|g| &g.id == pass_id) else {
                return not_applied(CommandResult::Rejected { reason: "That pass has already ended.".into() });
            };
            let what = if pass.kind == GrantKind::Global {
                "everything".to_string()
            } else if pass.kind == GrantKind::List {
                format!("everything in {}", pass.label)
            } else if !pass.label.is_empty() {
                pass.label.clone()
            } else {
                pass.target.clone()
            };
            let grants = end_grants(context.grants, now_ms, |g| g.id == pass.id);
            applied(format!("Relocked {what}."), list_id.clone(), Effect::Grants(grants), command.clone())
        }
        Command::ChangeBreaks { edit } => {
            let edit = break_edit.clone().unwrap_or_else(|| edit.clone());
            let summary = crate::breaks::describe_break_edit(&edit);
            applied(summary, None, Effect::Breaks(edit), command.clone())
        }
        _ => match apply_list_command(context.config, &command, &validation, &mut new_id) {
            Ok(change) => {
                let effect = if &change.config == context.config { Effect::None } else { Effect::Config(change.config) };
                applied(change.summary, Some(change.list_id), effect, command.clone())
            }
            Err(reason) => not_applied(CommandResult::Rejected { reason }),
        },
    }
}
