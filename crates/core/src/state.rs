//! The state the screens render (`blocklist:getState`, `blocklist:updated`).

use serde::Serialize;

use crate::decision::is_list_active;
use crate::model::{BlockList, BlockPageConfig, BlocklistConfig, InterventionPolicy};
use crate::passes::{active_grants, Grant};
use crate::time::{ms, Now};

/// A list plus whether its schedule says it is being enforced right now.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockListView {
    #[serde(flatten)]
    pub list: BlockList,
    pub active_now: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlocklistState {
    /// Master switch: watches apps and browsers. No password.
    pub enabled: bool,
    /// Optional extra: routes traffic through the local proxy. Needs a password.
    pub system_proxy_enabled: bool,
    pub lists: Vec<BlockListView>,
    pub block_page: BlockPageConfig,
    pub policy: InterventionPolicy,
    /// Passes that have not expired yet, latest-ending first.
    pub active_grants: Vec<Grant>,
    pub proxy_port: Option<u16>,
    pub proxy_error: Option<String>,
    pub automation_error: Option<String>,
}

/// Machine facts only the app knows.
#[derive(Debug, Clone, Default)]
pub struct MachineState {
    pub proxy_port: Option<u16>,
    pub proxy_error: Option<String>,
    pub automation_error: Option<String>,
}

pub fn build_state(config: &BlocklistConfig, grants: &[Grant], now: &Now, machine: &MachineState) -> BlocklistState {
    let mut active = active_grants(grants, ms(now));
    active.sort_by(|a, b| b.expires_at.cmp(&a.expires_at));
    BlocklistState {
        enabled: config.enabled,
        system_proxy_enabled: config.system_proxy_enabled,
        lists: config.lists.iter().map(|l| BlockListView { list: l.clone(), active_now: is_list_active(l, now) }).collect(),
        block_page: config.block_page.clone(),
        policy: config.policy.clone(),
        active_grants: active,
        proxy_port: machine.proxy_port,
        proxy_error: machine.proxy_error.clone(),
        automation_error: machine.automation_error.clone(),
    }
}
