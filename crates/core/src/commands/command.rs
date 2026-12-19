//! A command never carries a rule of its own. List changes are the same
//! `ListEdit`s the list screen builds, and setting changes the same
//! `SettingEdit`s the settings screens build. The variants beyond "edit a list"
//! and "change a setting" exist only because a caller names things the way a
//! person does — a list called "Morning Hook", an app called "Discord".

use serde::{Deserialize, Serialize};

use crate::breaks::BreakEdit;
use crate::list::ListEdit;
use crate::model::{RuleEffect, RuleKind};
use crate::settings::SettingEdit;

/// Who issued a command. Recorded in the action log.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Actor {
    User,
    Agent,
}

/// Where a command came from. The action log only tells the user from an
/// agent; an agent outside the app is also held to the outside rule
/// (`outside.rs`), since nobody is at the keyboard to object.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Caller {
    /// The screens.
    User,
    /// The in-app assistant, which the user is talking to.
    Assistant,
    /// A CLI, MCP client or script, over the local agent route.
    Outside,
}

impl Caller {
    pub fn actor(self) -> Actor {
        match self {
            Caller::User => Actor::User,
            Caller::Assistant | Caller::Outside => Actor::Agent,
        }
    }
}

/// How a caller points at a list: by stable id, or by the name the user knows it by.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ListRef {
    Id { id: String },
    Name { name: String },
}

/// A rule as stated, before it is canonical. For apps, `value` may be a bundle
/// id or an app's name; the validator resolves names against installed apps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuleSpec {
    pub kind: RuleKind,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect: Option<RuleEffect>,
}

/// Points at an existing rule: by id, or by its value or label.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RuleRef {
    Id { id: String },
    Value { value: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Command {
    /// Create a list called `name`, apply `edits`, then add `rules`.
    CreateList { name: String, edits: Vec<ListEdit>, rules: Vec<RuleSpec> },
    EditList { list: ListRef, edits: Vec<ListEdit> },
    AddRules { list: ListRef, rules: Vec<RuleSpec> },
    RemoveRules { list: ListRef, rules: Vec<RuleRef> },
    DeleteList { list: ListRef },
    SetListEnabled { list: ListRef, enabled: bool },
    ChangeSetting { edit: SettingEdit },
    /// Break settings, or pause / resume / take a break now.
    ChangeBreaks { edit: BreakEdit },
    /// End a live pass early.
    #[serde(rename_all = "camelCase")]
    Relock { pass_id: String },
}

pub const COMMAND_TYPES: [&str; 9] = [
    "createList",
    "editList",
    "addRules",
    "removeRules",
    "deleteList",
    "setListEnabled",
    "changeSetting",
    "changeBreaks",
    "relock",
];

impl Command {
    pub fn type_name(&self) -> &'static str {
        match self {
            Command::CreateList { .. } => "createList",
            Command::EditList { .. } => "editList",
            Command::AddRules { .. } => "addRules",
            Command::RemoveRules { .. } => "removeRules",
            Command::DeleteList { .. } => "deleteList",
            Command::SetListEnabled { .. } => "setListEnabled",
            Command::ChangeSetting { .. } => "changeSetting",
            Command::ChangeBreaks { .. } => "changeBreaks",
            Command::Relock { .. } => "relock",
        }
    }
}

/// What came of running a command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CommandResult {
    /// The change was made; `summary` is the one line the user and the action log see.
    #[serde(rename_all = "camelCase")]
    Applied { summary: String, list_id: Option<String> },
    /// Nothing changed: the input named something ambiguous or unknown. Ask, then retry.
    NeedsClarification { question: String, candidates: Vec<String> },
    /// Nothing changed: the command asked for something Block List cannot hold.
    Rejected { reason: String },
}

/// An installed application, as much as resolving "Discord" to a bundle id needs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAppRef {
    pub bundle_id: String,
    pub name: String,
}
