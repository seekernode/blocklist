//! Everything an agent needs to know before it acts, as one value, and a
//! compact plain-text rendering of it for a system prompt. Built from the same
//! config the screens read, so what an agent is told is what the user sees.

use std::collections::BTreeMap;

use serde::Serialize;

use crate::commands::ActionRecord;
use crate::decision::is_list_active;
use crate::model::{effective_limits, BlocklistConfig, InterventionMode, LimitKey, PassScope, RuleEffect, RuleKind};
use crate::passes::{Grant, GrantKind};
use crate::summaries::{describe_limit_value, describe_rule_parts, describe_schedule, describe_window, limit_label, mode_words};
use crate::time::{clock_text, ms, Now};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LimitView {
    pub value: i64,
    /// True when this list sets it; false when it follows the default.
    pub own: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RuleView {
    pub id: String,
    pub kind: RuleKind,
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effect: Option<RuleEffect>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListView {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub active_now: bool,
    pub mode: InterventionMode,
    pub schedule: String,
    pub instructions: String,
    pub pass_scope: PassScope,
    pub limits: BTreeMap<&'static str, LimitView>,
    pub rules: Vec<RuleView>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlockedView {
    pub pass_id: String,
    pub kind: GrantKind,
    pub label: String,
    pub minutes_left: i64,
    pub list_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BlockPageView {
    pub title: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStateView {
    pub blocking: bool,
    pub system_proxy: bool,
    /// When a global pause ends, or `None` when there is none.
    pub paused_until_ms: Option<i64>,
    pub defaults: BTreeMap<&'static str, i64>,
    pub default_mode: InterventionMode,
    pub house_rules: String,
    pub custom_instructions: String,
    /// Described windows, e.g. "Sun,Sat 22:00–07:00".
    pub always_blocked: Vec<String>,
    pub block_page: BlockPageView,
    pub lists: Vec<ListView>,
    pub unlocked: Vec<UnlockedView>,
    pub recent_actions: Vec<ActionRecord>,
}

pub fn build_app_state_view(config: &BlocklistConfig, passes: &[Grant], recent_actions: &[ActionRecord], now: &Now) -> AppStateView {
    let now_ms = ms(now);
    let policy = &config.policy;
    let defaults = effective_limits(None, policy);
    let live: Vec<&Grant> = passes.iter().filter(|g| g.expires_at > now_ms).collect();
    let pause = live.iter().find(|g| g.kind == GrantKind::Global);

    AppStateView {
        blocking: config.enabled,
        system_proxy: config.system_proxy_enabled,
        paused_until_ms: pause.map(|g| g.expires_at),
        defaults: LimitKey::ALL.iter().map(|k| (k.as_str(), defaults.get(*k))).collect(),
        default_mode: policy.default_mode,
        house_rules: policy.house_rules.clone(),
        custom_instructions: policy.custom_instructions.clone(),
        always_blocked: policy.always_blocked_windows.iter().map(describe_window).collect(),
        block_page: BlockPageView { title: config.block_page.title.clone(), message: config.block_page.message.clone() },
        lists: config
            .lists
            .iter()
            .map(|list| {
                let effective = effective_limits(Some(list), policy);
                ListView {
                    id: list.id.clone(),
                    name: list.name.clone(),
                    enabled: list.enabled,
                    active_now: is_list_active(list, now),
                    mode: list.intervention_mode,
                    schedule: describe_schedule(&list.schedule),
                    instructions: list.instructions.clone(),
                    pass_scope: list.pass_scope,
                    limits: LimitKey::ALL
                        .iter()
                        .map(|k| (k.as_str(), LimitView { value: effective.get(*k), own: list.limits.get(*k).is_some() }))
                        .collect(),
                    rules: list
                        .rules
                        .iter()
                        .map(|r| RuleView { id: r.id.clone(), kind: r.kind, value: r.value.clone(), label: r.label.clone(), effect: r.effect })
                        .collect(),
                }
            })
            .collect(),
        unlocked: live
            .iter()
            .filter(|g| g.kind != GrantKind::Global)
            .map(|g| UnlockedView {
                pass_id: g.id.clone(),
                kind: g.kind,
                label: match (g.kind, g.label.is_empty()) {
                    (GrantKind::List, _) => format!("everything in {}", if g.label.is_empty() { &g.target } else { &g.label }),
                    (_, true) => g.target.clone(),
                    (_, false) => g.label.clone(),
                },
                minutes_left: (((g.expires_at - now_ms) as f64) / 60_000.0).ceil().max(0.0) as i64,
                list_id: (!g.list_id.is_empty()).then(|| g.list_id.clone()),
            })
            .collect(),
        recent_actions: recent_actions.to_vec(),
    }
}

/// The kind once, then the rule: "domain youtube.com", "text “shorts”", "app Discord".
fn rule_line(rule: &RuleView) -> String {
    let described = describe_rule_parts(rule.kind, &rule.value, rule.label.as_deref(), rule.effect);
    match rule.kind {
        RuleKind::Text | RuleKind::Pattern => described,
        _ => format!("{} {described}", rule.kind.as_str()),
    }
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Compact enough to prepend to every agent prompt. `now` supplies the local
/// offset for clock times.
pub fn render_app_state(view: &AppStateView, now: &Now) -> String {
    let mut lines: Vec<String> = vec!["## Block List right now".into()];
    lines.push(format!(
        "Blocking: {}. System proxy: {}. {}",
        if view.blocking { "on" } else { "off" },
        if view.system_proxy { "on" } else { "off" },
        match view.paused_until_ms {
            Some(until) => format!("Everything paused until {}.", clock_text(now, until)),
            None => "Not paused.".into(),
        }
    ));
    let defaults: Vec<String> = LimitKey::ALL
        .iter()
        .map(|k| format!("{} {}", limit_label(*k), describe_limit_value(*k, Some(view.defaults[k.as_str()] as f64))))
        .collect();
    lines.push(format!("Defaults: {}. New lists: {}.", defaults.join("; "), mode_words(view.default_mode)));
    // Tools replace these wholesale, so the model must see the current values to add to them.
    lines.push(format!(
        "Always-blocked hours: {}.",
        if view.always_blocked.is_empty() { "(none)".to_string() } else { view.always_blocked.join("; ") }
    ));
    lines.push(format!(
        "House rules: {}",
        if view.house_rules.trim().is_empty() { "(none)".to_string() } else { one_line(&view.house_rules) }
    ));
    lines.push(format!(
        "Negotiator instructions: {}",
        if view.custom_instructions.trim().is_empty() { "(none)".to_string() } else { one_line(&view.custom_instructions) }
    ));
    lines.push(format!("Block screen: title “{}”, message “{}”", view.block_page.title, one_line(&view.block_page.message)));

    lines.push(String::new());
    lines.push("## Lists".into());
    if view.lists.is_empty() {
        lines.push("(none)".into());
    }
    for list in &view.lists {
        let status = if !list.enabled { "off" } else if list.active_now { "active now" } else { "off schedule" };
        lines.push(format!(
            "- “{}” [id {}] — {status}; way through: {}; schedule: {}",
            list.name,
            list.id,
            mode_words(list.mode),
            list.schedule
        ));
        let own: Vec<String> = LimitKey::ALL
            .iter()
            .filter(|k| list.limits[k.as_str()].own)
            .map(|k| format!("{} {}", limit_label(*k), describe_limit_value(*k, Some(list.limits[k.as_str()].value as f64))))
            .collect();
        if !own.is_empty() {
            lines.push(format!("  own limits: {}", own.join("; ")));
        }
        if list.pass_scope == PassScope::List {
            lines.push("  a pass unlocks the whole list".into());
        }
        if !list.instructions.trim().is_empty() {
            lines.push(format!("  instructions: {}", one_line(&list.instructions)));
        }
        let rules: Vec<String> = list.rules.iter().map(|r| format!("{} [id {}]", rule_line(r), r.id)).collect();
        lines.push(format!("  rules: {}", if rules.is_empty() { "(none)".to_string() } else { rules.join("; ") }));
    }

    if !view.unlocked.is_empty() {
        lines.push(String::new());
        lines.push("## Unlocked now".into());
        for p in &view.unlocked {
            lines.push(format!("- {}: {} min left [pass {}]", p.label, p.minutes_left, p.pass_id));
        }
    }
    if !view.recent_actions.is_empty() {
        lines.push(String::new());
        lines.push("## Recent changes".into());
        for a in &view.recent_actions {
            let actor = match a.actor {
                crate::commands::Actor::User => "user",
                crate::commands::Actor::Agent => "agent",
            };
            lines.push(format!("- {} {actor}: {}", clock_text(now, a.at_ms), a.summary));
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures::*;
    use crate::model::{BlockPageConfig, RuleKind::*};
    use crate::schedule::ScheduleWindow;
    use crate::time::local;

    fn render(config: BlocklistConfig) -> String {
        let now = local(2026, 9, 23, 10, 0);
        render_app_state(&build_app_state_view(&config, &[], &[], &now), &now)
    }

    fn list() -> crate::model::BlockList {
        list_with(vec![
            rule_id(Domain, "youtube.com", "r1", None),
            rule_id(Text, "shorts", "r2", None),
            rule_id(Pattern, "*", "r3", None),
            rule_id(App, "com.hnc.discord", "r4", Some("Discord")),
        ])
    }

    #[test]
    fn names_each_rule_kind_once() {
        let text = render(make_config(vec![list()]));
        assert!(text.contains("domain youtube.com [id r1]"));
        assert!(text.contains("text “shorts” [id r2]"));
        assert!(text.contains("every website [id r3]"));
        assert!(text.contains("app Discord [id r4]"));
        assert!(!text.contains("text text"));
    }

    #[test]
    fn shows_values_a_replacing_tool_overwrites() {
        let mut config = make_config(vec![list()]);
        config.policy.custom_instructions = "Be firm before noon.".into();
        config.policy.always_blocked_windows =
            vec![ScheduleWindow { id: "w".into(), days: vec![0, 6], start: "22:00".into(), end: "07:00".into() }];
        config.block_page = BlockPageConfig { title: "Not now".into(), message: "Back to work.".into() };
        let text = render(config);
        assert!(text.contains("Negotiator instructions: Be firm before noon."));
        assert!(text.contains("Always-blocked hours: Sun,Sat 22:00–07:00"));
        assert!(text.contains("Block screen: title “Not now”, message “Back to work.”"));
    }
}
