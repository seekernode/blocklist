//! The block screen's way through, end to end, minus the AI call.
//!
//! The gate decides whether a pass can be had and for how long, and the planner
//! decides which passes to mint. The app owns the model calls (TypeScript in
//! the UI layer) and minting: `prepare_request` says what to ask, and
//! `finish_request` turns the answer into the outcome and the passes.

use serde::{Deserialize, Serialize};

use crate::decision::{match_app, match_url, BlockMatch};
use crate::model::{effective_limits, BlocklistConfig, EffectiveLimits, InterventionMode, InterventionPolicy, PassScope};
use crate::negotiation::{
    check_request, pass_ceiling, passes_left, reason_pass, remaining_minutes, resolve_verdict, unavailable_reason, GateContext,
    NegotiationOutcome, Verdict,
};
use crate::passes::{usage_today, Grant, GrantSource, UsageToday};
use crate::planner::{identify, negotiable_targets, plan_grants, BlockTarget, GrantPlan, NegotiableTarget, PlanInput};
use crate::summaries::describe_rule_target;
use crate::time::{local_time_text, ms, Now};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterventionContext {
    /// "site" or "app".
    pub kind: String,
    pub value: String,
    pub label: String,
    pub list_name: String,
    /// The rule that blocked it, e.g. "every website", for the block screen to name.
    pub rule_label: String,
    pub mode: InterventionMode,
    pub breathe_seconds: i64,
    pub min_reason_length: i64,
    /// Passes still available today, or `None` when there is no limit.
    pub passes_left: Option<i64>,
    /// Minutes left in this list's daily budget, or `None` when there is none.
    pub minutes_left: Option<f64>,
    pub unavailable_reason: Option<String>,
    pub return_url: Option<String>,
    /// What the block page sends back: the full address for a site, the bundle id
    /// *as macOS reports it* for an app. `value` is lowercased for matching, and
    /// NSRunningApplication lookup is case-sensitive.
    pub target_value: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterventionOutcome {
    /// "allow" or "deny".
    pub decision: String,
    pub minutes: i64,
    pub message: String,
    /// Where a site's Continue button goes. Apps are reopened by the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirect_to: Option<String>,
}

fn find_match(target: &BlockTarget, config: &BlocklistConfig, grants: &[Grant], now: &Now) -> Option<BlockMatch> {
    match target {
        BlockTarget::Site { url, .. } => match_url(config, grants, url, now),
        BlockTarget::App { bundle_id, .. } => match_app(config, grants, bundle_id, now),
    }
}

fn kind_text(target: &BlockTarget) -> &'static str {
    match target {
        BlockTarget::Site { .. } => "site",
        BlockTarget::App { .. } => "app",
    }
}

/// Whether the target is still blocked; the block screen's "Open" button must
/// refuse while it is, so it is never a way past the screen without a pass.
pub fn is_blocked(target: &BlockTarget, config: &BlocklistConfig, grants: &[Grant], now: &Now) -> bool {
    find_match(target, config, grants, now).is_some()
}

/// What the block screen shows before anyone types.
pub fn describe(target: &BlockTarget, config: &BlocklistConfig, grants: &[Grant], now: &Now) -> InterventionContext {
    let id = identify(target);
    let policy = &config.policy;
    let found = find_match(target, config, grants, now);
    let list = found.as_ref().map(|m| &m.list);
    let limits = effective_limits(list, policy);
    let usage = usage_today(grants, id.kind, &id.value, list.map(|l| l.id.as_str()), now);
    InterventionContext {
        kind: kind_text(target).into(),
        value: id.value,
        label: id.label,
        list_name: list.map(|l| l.name.clone()).unwrap_or_default(),
        rule_label: found
            .as_ref()
            .map(|m| describe_rule_target(m.rule.kind, &m.rule.value, m.rule.label.as_deref()))
            .unwrap_or_default(),
        mode: list.map(|l| l.intervention_mode).unwrap_or(InterventionMode::Block),
        breathe_seconds: limits.breathe_seconds,
        min_reason_length: limits.min_reason_length,
        passes_left: passes_left(&limits, &usage),
        minutes_left: remaining_minutes(&limits, &usage),
        unavailable_reason: unavailable_reason(policy, &limits, &usage, now),
        return_url: match target {
            BlockTarget::Site { url, .. } => Some(url.clone()),
            _ => None,
        },
        target_value: match target {
            BlockTarget::Site { url, .. } => url.clone(),
            BlockTarget::App { bundle_id, .. } => bundle_id.clone(),
        },
    }
}

/// What the AI check is told; mirrors the TypeScript `AICheckRequest`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCheckInput {
    pub label: String,
    pub list_name: String,
    /// The list's own instructions: its rules.
    pub list_rules: String,
    /// House rules say what's allowed. The negotiator's extra instructions say how it
    /// should behave, often about other lists; as "rules" they left the check unable to judge.
    pub instructions: String,
    pub reason: String,
    pub local_time: String,
    pub minutes_used_today: f64,
    pub passes_today: i64,
    pub ceiling_minutes: Option<f64>,
}

/// What the negotiator is told; mirrors the TypeScript `NegotiationRequest`
/// with `now` as epoch milliseconds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NegotiatorInput {
    pub label: String,
    pub list_name: String,
    pub list_instructions: String,
    pub available_targets: Vec<NegotiableTarget>,
    /// `list` means any pass already lifts the whole list, so `wholeList` changes nothing.
    pub pass_scope: PassScope,
    pub reason: String,
    pub policy: InterventionPolicy,
    pub max_minutes_per_pass: i64,
    pub usage: UsageToday,
    pub remaining_minutes: Option<f64>,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRequest {
    /// Present in aiCheck mode: ask this first, and only go to the negotiator if it is unsure.
    pub ai_check: Option<AiCheckInput>,
    pub negotiator: NegotiatorInput,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Prepared {
    /// Nothing more to ask: the outcome stands and nothing is minted.
    Refused { outcome: InterventionOutcome },
    /// A reason pass (or "this isn't blocked"): mint `plan.grants`, if any.
    Granted { outcome: InterventionOutcome, plan: Option<GrantPlan> },
    /// Ask the model, then call `finish_request`.
    NeedsAi { request: AiRequest },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AiAnswer {
    /// The AI check settled it.
    Settled { verdict: Option<Verdict>, note: String },
    /// The negotiator answered; `verdict: None` means unavailable, explained by `problem`.
    Negotiated { verdict: Option<Verdict>, problem: String, note: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finished {
    pub outcome: InterventionOutcome,
    /// Passes to mint, when granted.
    pub plan: Option<GrantPlan>,
}

struct Gathered {
    found: BlockMatch,
    limits: EffectiveLimits,
    usage: UsageToday,
    reason: String,
}

fn gather(target: &BlockTarget, reason: &str, config: &BlocklistConfig, grants: &[Grant], now: &Now) -> Option<Gathered> {
    let id = identify(target);
    let found = find_match(target, config, grants, now)?;
    let limits = effective_limits(Some(&found.list), &config.policy);
    let usage = usage_today(grants, id.kind, &id.value, Some(&found.list.id), now);
    Some(Gathered { found, limits, usage, reason: reason.trim().to_string() })
}

fn allow(target: &BlockTarget, minutes: i64, message: String) -> InterventionOutcome {
    InterventionOutcome {
        decision: "allow".into(),
        minutes,
        message,
        redirect_to: match target {
            BlockTarget::Site { url, .. } => Some(url.clone()),
            _ => None,
        },
    }
}

fn deny(message: String) -> InterventionOutcome {
    InterventionOutcome { decision: "deny".into(), minutes: 0, message, redirect_to: None }
}

/// `asked_whole_list` is the verdict's choice; a list set to `PassScope::List` lifts the whole list whatever it says.
fn grant(
    target: &BlockTarget,
    g: &Gathered,
    outcome: NegotiationOutcome,
    judged: bool,
    named: &[String],
    asked_whole_list: bool,
    note: &str,
) -> Finished {
    match outcome {
        NegotiationOutcome::Denied { message } => Finished { outcome: deny(format!("{message}{note}")), plan: None },
        NegotiationOutcome::Granted { minutes, message, fallback } => {
            let list = &g.found.list;
            let whole_list = list.pass_scope == PassScope::List || asked_whole_list;
            let plan = plan_grants(PlanInput {
                target,
                list,
                source: if fallback { GrantSource::Reason } else { GrantSource::Ai },
                minutes: minutes as f64,
                reason: &g.reason,
                verdict: if judged { &message } else { "" },
                named,
                whole_list,
            });
            let also = if whole_list {
                format!(" Everything in {} is unlocked.", list.name)
            } else if plan.also_unlocked.is_empty() {
                String::new()
            } else {
                format!(" Also unlocked {}.", plan.also_unlocked.join(", "))
            };
            Finished { outcome: allow(target, minutes, format!("{message}{also}{note}")), plan: Some(plan) }
        }
    }
}

pub fn prepare_request(target: &BlockTarget, reason: &str, config: &BlocklistConfig, grants: &[Grant], now: &Now) -> Prepared {
    let Some(g) = gather(target, reason, config, grants, now) else {
        return Prepared::Granted { outcome: allow(target, 0, "This isn't blocked.".into()), plan: None };
    };
    let list = &g.found.list;
    let policy = &config.policy;
    let gate = GateContext { mode: list.intervention_mode, list_name: &list.name, policy, limits: g.limits, usage: g.usage, now };
    if let Some(NegotiationOutcome::Denied { message }) = check_request(&g.reason, &gate) {
        return Prepared::Refused { outcome: deny(message) };
    }

    match list.intervention_mode {
        InterventionMode::Negotiate | InterventionMode::AiCheck => {
            let id = identify(target);
            let ai_check = (list.intervention_mode == InterventionMode::AiCheck).then(|| AiCheckInput {
                label: id.label.clone(),
                list_name: list.name.clone(),
                list_rules: list.instructions.clone(),
                instructions: policy.house_rules.trim().into(),
                reason: g.reason.clone(),
                local_time: local_time_text(now),
                minutes_used_today: g.usage.minutes,
                passes_today: g.usage.passes,
                ceiling_minutes: pass_ceiling(&g.limits, &g.usage),
            });
            Prepared::NeedsAi {
                request: AiRequest {
                    ai_check,
                    negotiator: NegotiatorInput {
                        label: id.label,
                        list_name: list.name.clone(),
                        list_instructions: list.instructions.clone(),
                        available_targets: negotiable_targets(list),
                        pass_scope: list.pass_scope,
                        reason: g.reason.clone(),
                        policy: policy.clone(),
                        max_minutes_per_pass: g.limits.max_minutes_per_pass,
                        usage: g.usage,
                        remaining_minutes: remaining_minutes(&g.limits, &g.usage),
                        now_ms: ms(now),
                    },
                },
            }
        }
        _ => {
            let finished = grant(target, &g, reason_pass(&g.limits, &g.usage), false, &[], false, "");
            Prepared::Granted { outcome: finished.outcome, plan: finished.plan }
        }
    }
}

/// Re-checks the gate (time may have passed while the model thought) and
/// resolves the answer against the list's limits.
pub fn finish_request(target: &BlockTarget, reason: &str, config: &BlocklistConfig, grants: &[Grant], now: &Now, answer: &AiAnswer) -> Finished {
    let Some(g) = gather(target, reason, config, grants, now) else {
        return Finished { outcome: allow(target, 0, "This isn't blocked.".into()), plan: None };
    };
    let list = &g.found.list;
    let gate = GateContext { mode: list.intervention_mode, list_name: &list.name, policy: &config.policy, limits: g.limits, usage: g.usage, now };
    if let Some(NegotiationOutcome::Denied { message }) = check_request(&g.reason, &gate) {
        return Finished { outcome: deny(message), plan: None };
    }
    let (outcome, named, whole_list, note) = match answer {
        AiAnswer::Settled { verdict, note } => {
            (resolve_verdict(verdict.as_ref(), "", &g.limits, &g.usage), vec![], false, note.clone())
        }
        AiAnswer::Negotiated { verdict, problem, note } => (
            resolve_verdict(verdict.as_ref(), problem, &g.limits, &g.usage),
            verdict.as_ref().map(|v| v.targets.clone()).unwrap_or_default(),
            verdict.as_ref().is_some_and(|v| v.whole_list),
            note.clone(),
        ),
    };
    let note = if note.is_empty() { String::new() } else { format!(" {note}") };
    grant(target, &g, outcome, true, &named, whole_list, &note)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures::*;
    use crate::model::{BlockList, RuleKind::*};
    use crate::negotiation::Decision;
    use crate::planner::{app_target, site_target};
    use crate::time::local;

    fn now() -> Now {
        local(2026, 9, 23, 10, 0)
    }

    fn config(mode: InterventionMode) -> BlocklistConfig {
        let list = BlockList {
            id: "hook".into(),
            name: "Hook".into(),
            intervention_mode: mode,
            ..list_with(vec![rule_id(App, "com.hnc.discord", "r1", Some("Discord")), rule(Domain, "slack.com")])
        };
        make_config(vec![list])
    }

    #[test]
    fn not_blocked_is_allowed_without_passes() {
        let target = site_target("https://example.com/").unwrap();
        assert!(matches!(prepare_request(&target, "x", &config(InterventionMode::Reason), &[], &now()), Prepared::Granted { plan: None, .. }));
    }

    #[test]
    fn block_mode_refuses() {
        let target = app_target("com.hnc.Discord", "Discord");
        assert!(matches!(prepare_request(&target, "a long enough reason", &config(InterventionMode::Block), &[], &now()), Prepared::Refused { .. }));
    }

    #[test]
    fn reason_mode_grants_the_reason_pass() {
        let target = app_target("com.hnc.Discord", "Discord");
        match prepare_request(&target, "a long enough reason", &config(InterventionMode::Reason), &[], &now()) {
            Prepared::Granted { outcome, plan: Some(plan) } => {
                assert_eq!(outcome.decision, "allow");
                assert_eq!(outcome.minutes, 5);
                assert_eq!(plan.grants[0].target, "com.hnc.discord");
                assert_eq!(plan.grants[0].source, GrantSource::Reason);
                assert_eq!(plan.grants[0].verdict, "");
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn negotiate_asks_then_finishes_with_companions() {
        let target = app_target("com.hnc.Discord", "Discord");
        let config = config(InterventionMode::Negotiate);
        let Prepared::NeedsAi { request } = prepare_request(&target, "a call with the team", &config, &[], &now()) else { panic!() };
        assert!(request.ai_check.is_none());
        assert_eq!(request.negotiator.available_targets.len(), 2);
        let answer = AiAnswer::Negotiated {
            verdict: Some(Verdict { decision: Decision::Allow, minutes: 30, message: "Go.".into(), targets: vec!["slack.com".into()], whole_list: false }),
            problem: String::new(),
            note: String::new(),
        };
        let done = finish_request(&target, "a call with the team", &config, &[], &now(), &answer);
        assert_eq!(done.outcome.message, "Go. Also unlocked slack.com.");
        let plan = done.plan.unwrap();
        assert_eq!(plan.grants.len(), 2);
        assert_eq!(plan.grants[0].source, GrantSource::Ai);
        assert_eq!(plan.grants[0].verdict, "Go.");
    }

    #[test]
    fn whole_list_setting_makes_every_pass_lift_the_list() {
        let target = app_target("com.hnc.Discord", "Discord");
        let mut config = config(InterventionMode::Reason);
        config.lists[0].pass_scope = PassScope::List;
        let Prepared::Granted { outcome, plan: Some(plan) } = prepare_request(&target, "a long enough reason", &config, &[], &now()) else { panic!() };
        assert!(outcome.message.ends_with("Everything in Hook is unlocked."), "{}", outcome.message);
        assert_eq!(plan.grants.len(), 1);
        assert_eq!(plan.grants[0].kind, crate::passes::GrantKind::List);
        assert_eq!(plan.grants[0].target, "hook");
    }

    #[test]
    fn negotiator_can_lift_the_whole_list_but_a_deny_mints_nothing() {
        let target = app_target("com.hnc.Discord", "Discord");
        let config = config(InterventionMode::Negotiate);
        let Prepared::NeedsAi { request } = prepare_request(&target, "off work for an hour", &config, &[], &now()) else { panic!() };
        assert_eq!(request.negotiator.pass_scope, PassScope::Entry);
        let verdict = |decision| Verdict { decision, minutes: 60, message: "Go.".into(), targets: vec![], whole_list: true };
        let allowed = AiAnswer::Negotiated { verdict: Some(verdict(Decision::Allow)), problem: String::new(), note: String::new() };
        let plan = finish_request(&target, "off work for an hour", &config, &[], &now(), &allowed).plan.unwrap();
        assert_eq!(plan.grants.len(), 1);
        assert_eq!(plan.grants[0].kind, crate::passes::GrantKind::List);
        let denied = AiAnswer::Negotiated { verdict: Some(verdict(Decision::Deny)), problem: String::new(), note: String::new() };
        assert!(finish_request(&target, "off work for an hour", &config, &[], &now(), &denied).plan.is_none());
    }

    #[test]
    fn ai_check_mode_carries_both_inputs_and_unavailable_falls_back() {
        let target = site_target("https://slack.com/").unwrap();
        let config = config(InterventionMode::AiCheck);
        let Prepared::NeedsAi { request } = prepare_request(&target, "a call with the team", &config, &[], &now()) else { panic!() };
        assert!(request.ai_check.is_some());
        let answer = AiAnswer::Negotiated { verdict: None, problem: "Nobody's home.".into(), note: "(AI check unsure)".into() };
        let done = finish_request(&target, "a call with the team", &config, &[], &now(), &answer);
        assert_eq!(done.outcome.message, "Nobody's home. Falling back to your usual 5 minutes. (AI check unsure)");
        assert_eq!(done.outcome.redirect_to.as_deref(), Some("https://slack.com/"));
        assert_eq!(done.plan.unwrap().grants[0].source, GrantSource::Reason);
    }
}
