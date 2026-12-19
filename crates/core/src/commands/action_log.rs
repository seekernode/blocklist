//! The last few things that changed, and who changed them. The user's own
//! changes are recorded too, tagged by actor: an agent about to adjust a list
//! should know the user raised its limit five minutes ago. Capped by count.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::command::Actor;
use crate::json::{num_of, record, str_of};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionRecord {
    pub at_ms: i64,
    pub actor: Actor,
    /// The command type, e.g. "editList".
    pub command: String,
    /// The list it touched, when there was one.
    pub list_id: Option<String>,
    pub summary: String,
}

pub const MAX_ACTIONS: usize = 50;
/// How many recent actions the agent is shown.
pub const RECENT_ACTION_COUNT: usize = 10;

pub fn sanitize_actions(value: &Value) -> Vec<ActionRecord> {
    let Some(entries) = value.as_array() else { return vec![] };
    entries
        .iter()
        .filter_map(|entry| {
            let map = record(entry)?;
            Some(ActionRecord {
                at_ms: num_of(map, "atMs")? as i64,
                actor: if str_of(map, "actor") == Some("agent") { Actor::Agent } else { Actor::User },
                command: str_of(map, "command").unwrap_or("command").into(),
                list_id: str_of(map, "listId").map(str::to_string),
                summary: str_of(map, "summary")?.into(),
            })
        })
        .collect()
}

/// Appends `record`, keeping only the newest `MAX_ACTIONS`. Oldest first.
pub fn append_action(records: &[ActionRecord], record: ActionRecord) -> Vec<ActionRecord> {
    let mut out = records.to_vec();
    out.push(record);
    let skip = out.len().saturating_sub(MAX_ACTIONS);
    out.into_iter().skip(skip).collect()
}

/// The newest `limit`, oldest first.
pub fn recent_actions(records: &[ActionRecord], limit: usize) -> Vec<ActionRecord> {
    records[records.len().saturating_sub(limit)..].to_vec()
}
