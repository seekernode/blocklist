//! Small builders shared by the tests. Ids are sequential so assertions can name them.

use crate::model::{create_default_config, BlockList, BlockRule, BlocklistConfig, InterventionMode, ListLimits, PassScope, RuleKind};
use crate::schedule::Schedule;

pub fn id_maker(prefix: &str) -> impl FnMut() -> String {
    let prefix = prefix.to_string();
    let mut next = 0;
    move || {
        next += 1;
        format!("{prefix}{next}")
    }
}

pub fn make_list() -> BlockList {
    BlockList {
        id: "list1".into(),
        name: "Focus".into(),
        enabled: true,
        rules: vec![],
        schedule: Schedule::default(),
        intervention_mode: InterventionMode::Negotiate,
        instructions: String::new(),
        limits: ListLimits::default(),
        pass_scope: PassScope::Entry,
    }
}

pub fn list_with(rules: Vec<BlockRule>) -> BlockList {
    BlockList { rules, ..make_list() }
}

pub fn rule(kind: RuleKind, value: &str) -> BlockRule {
    BlockRule { id: value.into(), kind, effect: None, value: value.into(), label: None }
}

pub fn rule_id(kind: RuleKind, value: &str, id: &str, label: Option<&str>) -> BlockRule {
    BlockRule { id: id.into(), kind, effect: None, value: value.into(), label: label.map(str::to_string) }
}

pub fn allow(kind: RuleKind, value: &str) -> BlockRule {
    BlockRule { effect: Some(crate::model::RuleEffect::Allow), ..rule_id(kind, value, &format!("allow-{value}"), None) }
}

pub fn make_config(lists: Vec<BlockList>) -> BlocklistConfig {
    BlocklistConfig { enabled: true, lists, ..create_default_config() }
}
