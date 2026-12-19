//! Which passes a way through mints.
//!
//! The thing the user hit is always covered. A verdict may name more entries
//! from the same list ("I need Slack and Discord for this call"); those are
//! mapped back onto the list's real rules, and anything the model invents is
//! dropped, so a verdict can never open something outside its list. Extra
//! entries become companion passes: they count as passes for their own target
//! but not again against the list's daily minutes.

use serde::{Deserialize, Serialize};
use url::Url;

use crate::model::{BlockList, BlockRule, RuleKind};
use crate::passes::{GrantKind, GrantSource, NewGrant};
use crate::pattern::hostname;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BlockTarget {
    Site { url: String, host: String },
    #[serde(rename_all = "camelCase")]
    App { bundle_id: String, name: String },
}

pub fn site_target(url: &str) -> Option<BlockTarget> {
    let parsed = Url::parse(url).ok()?;
    let host = hostname(&parsed).to_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host).to_string();
    (!host.is_empty()).then(|| BlockTarget::Site { url: url.into(), host })
}

pub fn app_target(bundle_id: &str, name: &str) -> BlockTarget {
    BlockTarget::App {
        bundle_id: bundle_id.into(),
        name: if name.is_empty() { bundle_id.into() } else { name.into() },
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    pub kind: GrantKind,
    pub value: String,
    pub label: String,
}

/// The canonical identity of a target. Bundle ids are lowercased because rules
/// store them lowercased while macOS reports them mixed case
/// (`com.brave.Browser`). Restoring the app still needs the original
/// `bundle_id`, since that lookup is case-sensitive.
pub fn identify(target: &BlockTarget) -> Identity {
    match target {
        BlockTarget::Site { host, .. } => Identity { kind: GrantKind::Site, value: host.clone(), label: host.clone() },
        BlockTarget::App { bundle_id, name } => {
            Identity { kind: GrantKind::App, value: bundle_id.to_lowercase(), label: name.clone() }
        }
    }
}

/// An entry of a list, as the negotiator may name it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NegotiableTarget {
    /// The exact string the model should put in `targets`.
    pub value: String,
    pub label: String,
    /// "site" or "app".
    pub kind: GrantKind,
}

/// What in a list can be unlocked by name. Text rules are excluded: they match
/// an open-ended set of hosts, so there is nothing concrete to open.
fn rule_to_target(rule: &BlockRule) -> Option<NegotiableTarget> {
    // An allow rule is never blocked, so there is nothing to unlock.
    if rule.is_allow() {
        return None;
    }
    match rule.kind {
        RuleKind::App => Some(NegotiableTarget {
            kind: GrantKind::App,
            value: rule.value.clone(),
            label: rule.label.clone().unwrap_or_else(|| rule.value.clone()),
        }),
        RuleKind::Domain => Some(NegotiableTarget { kind: GrantKind::Site, value: rule.value.clone(), label: rule.value.clone() }),
        RuleKind::Url => {
            let host = rule.value.split('/').next().unwrap_or("");
            (!host.is_empty()).then(|| NegotiableTarget { kind: GrantKind::Site, value: host.into(), label: rule.value.clone() })
        }
        _ => None,
    }
}

pub fn negotiable_targets(list: &BlockList) -> Vec<NegotiableTarget> {
    let mut out: Vec<NegotiableTarget> = vec![];
    for target in list.rules.iter().filter_map(rule_to_target) {
        if !out.iter().any(|t| t.kind == target.kind && t.value == target.value) {
            out.push(target);
        }
    }
    out
}

/// Maps names onto real entries. The second list holds what matched nothing, for the log.
pub fn resolve_named(available: &[NegotiableTarget], named: &[String]) -> (Vec<NegotiableTarget>, Vec<String>) {
    let mut found: Vec<NegotiableTarget> = vec![];
    let mut unknown = vec![];
    for name in named {
        let key = name.trim().to_lowercase();
        // Later entries win in a Map built from the list, so search from the end.
        let entry = available
            .iter()
            .rev()
            .find(|e| e.value.to_lowercase() == key)
            .or_else(|| available.iter().rev().find(|e| e.label.to_lowercase() == key));
        match entry {
            None => unknown.push(name.clone()),
            Some(entry) => {
                if !found.iter().any(|o| o.kind == entry.kind && o.value == entry.value) {
                    found.push(entry.clone());
                }
            }
        }
    }
    (found, unknown)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantPlan {
    /// The primary pass first, then any companions.
    pub grants: Vec<NewGrant>,
    /// Labels of the companions, for the message shown to the user.
    pub also_unlocked: Vec<String>,
    /// Names the verdict used that are not in the list.
    pub ignored: Vec<String>,
}

pub struct PlanInput<'a> {
    pub target: &'a BlockTarget,
    pub list: &'a BlockList,
    pub source: GrantSource,
    pub minutes: f64,
    pub reason: &'a str,
    pub verdict: &'a str,
    /// Entries the verdict named; empty for a reason pass.
    pub named: &'a [String],
    /// Lift the whole list instead of the target and the named entries.
    pub whole_list: bool,
}

/// The passes one granted request mints.
pub fn plan_grants(input: PlanInput) -> GrantPlan {
    let Identity { kind, value, label } = identify(input.target);
    let shared = |kind: GrantKind, target: String, label: String, companion: Option<bool>| NewGrant {
        kind,
        target,
        label,
        source: input.source,
        reason: input.reason.into(),
        verdict: input.verdict.into(),
        minutes: input.minutes,
        list_id: Some(input.list.id.clone()),
        companion,
    };
    if input.whole_list {
        let list = shared(GrantKind::List, input.list.id.clone(), input.list.name.clone(), None);
        return GrantPlan { grants: vec![list], also_unlocked: vec![], ignored: vec![] };
    }
    let (found, unknown) = resolve_named(&negotiable_targets(input.list), input.named);
    let extras: Vec<NegotiableTarget> = found.into_iter().filter(|e| !(e.kind == kind && e.value == value)).collect();

    let mut grants = vec![shared(kind, value.clone(), label, None)];
    grants.extend(extras.iter().map(|e| shared(e.kind, e.value.clone(), e.label.clone(), Some(true))));
    GrantPlan { grants, also_unlocked: extras.iter().map(|e| e.label.clone()).collect(), ignored: unknown }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures::*;
    use crate::model::RuleKind::*;

    fn list() -> BlockList {
        BlockList {
            id: "hook".into(),
            ..list_with(vec![rule_id(App, "com.hnc.discord", "r1", Some("Discord")), rule(Domain, "slack.com"), rule(Text, "shorts")])
        }
    }

    #[test]
    fn covers_what_was_hit_canonically() {
        let target = app_target("com.hnc.Discord", "Discord");
        let plan = plan_grants(PlanInput {
            target: &target,
            list: &list(),
            source: GrantSource::Ai,
            minutes: 300.0,
            reason: "done all three",
            verdict: "ok",
            named: &[],
            whole_list: false,
        });
        assert_eq!(plan.grants.len(), 1);
        assert_eq!(plan.grants[0].target, "com.hnc.discord");
        assert_eq!(plan.grants[0].list_id.as_deref(), Some("hook"));
    }

    #[test]
    fn named_entries_become_companions() {
        let target = app_target("com.hnc.Discord", "Discord");
        let named = vec!["Slack.com".to_string(), "discord".into(), "twitter.com".into()];
        let plan = plan_grants(PlanInput {
            target: &target,
            list: &list(),
            source: GrantSource::Ai,
            minutes: 30.0,
            reason: "call",
            verdict: "ok",
            named: &named,
            whole_list: false,
        });
        let got: Vec<(String, bool)> = plan.grants.iter().map(|g| (g.target.clone(), g.companion.unwrap_or(false))).collect();
        assert_eq!(got, vec![("com.hnc.discord".into(), false), ("slack.com".into(), true)]);
        assert_eq!(plan.also_unlocked, vec!["slack.com"]);
        assert_eq!(plan.ignored, vec!["twitter.com"]);
    }

    #[test]
    fn whole_list_is_one_pass_for_the_list() {
        let target = app_target("com.hnc.Discord", "Discord");
        let named = vec!["slack.com".to_string()];
        let plan = plan_grants(PlanInput {
            target: &target,
            list: &list(),
            source: GrantSource::Reason,
            minutes: 60.0,
            reason: "off work",
            verdict: "",
            named: &named,
            whole_list: true,
        });
        assert_eq!(plan.grants.len(), 1);
        assert_eq!(plan.grants[0].kind, GrantKind::List);
        assert_eq!(plan.grants[0].target, "hook");
        assert_eq!(plan.grants[0].list_id.as_deref(), Some("hook"));
        assert!(plan.also_unlocked.is_empty());
    }
}
