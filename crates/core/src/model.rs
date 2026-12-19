//! The block list model: types, defaults, normalisation, and sanitising.
//!
//! `sanitize_*` reads whatever is on disk, dropping what is
//! unusable instead of failing.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ids::new_id;
use crate::json::{bool_of, clamp_round, num_of, record, slice_chars, str_of};
use crate::schedule::{parse_time_of_day, Schedule, ScheduleMode, ScheduleWindow};

/// How a list behaves when you hit it.
/// - `block` offers no way through.
/// - `reason` grants a fixed pass once you write down why.
/// - `negotiate` asks the AI to decide, inside the policy's hard caps.
/// - `aiCheck` has a decision model judge the reason first; what it is unsure
///   about goes on to the negotiator.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InterventionMode {
    Block,
    Reason,
    Negotiate,
    AiCheck,
}

impl InterventionMode {
    pub const ALL: [InterventionMode; 4] =
        [InterventionMode::Block, InterventionMode::Reason, InterventionMode::Negotiate, InterventionMode::AiCheck];

    pub fn as_str(self) -> &'static str {
        match self {
            InterventionMode::Block => "block",
            InterventionMode::Reason => "reason",
            InterventionMode::Negotiate => "negotiate",
            InterventionMode::AiCheck => "aiCheck",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|m| m.as_str() == value)
    }
}

/// What one pass on a list lets through.
/// - `entry` covers the app or site that was asked for, plus anything the
///   negotiator names alongside it.
/// - `list` covers everything the list blocks, until the pass runs out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PassScope {
    #[default]
    Entry,
    List,
}

impl PassScope {
    pub fn as_str(self) -> &'static str {
        match self {
            PassScope::Entry => "entry",
            PassScope::List => "list",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "entry" => Some(PassScope::Entry),
            "list" => Some(PassScope::List),
            _ => None,
        }
    }

    fn is_entry(&self) -> bool {
        *self == PassScope::Entry
    }
}

/// Limits use 0 to mean "no limit", so the negotiator can hand out hours when a
/// task plainly needs them.
pub const NO_LIMIT: i64 = 0;

/// Long instructions cost tokens on every request, so keep them bounded.
pub const MAX_CUSTOM_INSTRUCTIONS: usize = 2000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterventionPolicy {
    /// 0 = no ceiling on a single pass.
    pub max_minutes_per_pass: i64,
    /// 0 = unlimited passes per target per day.
    pub max_passes_per_site_per_day: i64,
    /// 0 = no daily minute budget.
    pub daily_total_minutes: i64,
    /// Minutes granted by a written reason, and by the fallback when AI is down.
    pub reason_pass_minutes: i64,
    /// Seconds to wait before the request form unlocks.
    pub breathe_seconds: i64,
    pub min_reason_length: i64,
    pub default_mode: InterventionMode,
    /// Free-text rules the negotiator is told to hold you to.
    pub house_rules: String,
    /// Extra instructions appended to the negotiator's built-in system prompt.
    pub custom_instructions: String,
    /// Windows where no pass is granted, whatever the reason.
    pub always_blocked_windows: Vec<ScheduleWindow>,
    /// Minutes of warning before a scheduled list starts blocking; 0 is off.
    pub heads_up_minutes: i64,
}

impl Default for InterventionPolicy {
    fn default() -> Self {
        InterventionPolicy {
            max_minutes_per_pass: NO_LIMIT,
            max_passes_per_site_per_day: 3,
            daily_total_minutes: NO_LIMIT,
            reason_pass_minutes: 5,
            breathe_seconds: 10,
            min_reason_length: 12,
            default_mode: InterventionMode::Block,
            house_rules: String::new(),
            custom_instructions: String::new(),
            always_blocked_windows: vec![],
            heads_up_minutes: crate::heads_up::DEFAULT_HEADS_UP_MINUTES,
        }
    }
}

/// - `domain` blocks a host and every subdomain of it.
/// - `url` blocks one exact address, path and query included.
/// - `text` blocks any address containing the text; a site path
///   (`github.com/acme`) means that path and everything under it.
/// - `pattern` blocks addresses matching a wildcard or a regular expression.
/// - `app` blocks a macOS application by bundle id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleKind {
    App,
    Domain,
    Pattern,
    Text,
    Url,
}

impl RuleKind {
    pub const ALL: [RuleKind; 5] = [RuleKind::Domain, RuleKind::Url, RuleKind::Text, RuleKind::Pattern, RuleKind::App];

    pub fn as_str(self) -> &'static str {
        match self {
            RuleKind::Domain => "domain",
            RuleKind::Url => "url",
            RuleKind::Text => "text",
            RuleKind::Pattern => "pattern",
            RuleKind::App => "app",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.as_str() == value)
    }
}

/// What a rule does when it matches. `allow` carves an exception out of the
/// same list's broader block rules; it never affects another list.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleEffect {
    Block,
    Allow,
}

impl RuleEffect {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "block" => Some(RuleEffect::Block),
            "allow" => Some(RuleEffect::Allow),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockRule {
    pub id: String,
    pub kind: RuleKind,
    /// Omitted for block, the default, so older configs read unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect: Option<RuleEffect>,
    /// Already normalized for its kind; compare against it directly.
    pub value: String,
    /// Display name, for kinds whose value isn't readable. Apps use this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

impl BlockRule {
    pub fn is_allow(&self) -> bool {
        self.effect == Some(RuleEffect::Allow)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LimitKey {
    MaxMinutesPerPass,
    MaxPassesPerDay,
    DailyMinutes,
    ReasonPassMinutes,
    BreatheSeconds,
    MinReasonLength,
}

impl LimitKey {
    /// In the order the screens and summaries list them.
    pub const ALL: [LimitKey; 6] = [
        LimitKey::MaxMinutesPerPass,
        LimitKey::DailyMinutes,
        LimitKey::MaxPassesPerDay,
        LimitKey::ReasonPassMinutes,
        LimitKey::BreatheSeconds,
        LimitKey::MinReasonLength,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            LimitKey::MaxMinutesPerPass => "maxMinutesPerPass",
            LimitKey::MaxPassesPerDay => "maxPassesPerDay",
            LimitKey::DailyMinutes => "dailyMinutes",
            LimitKey::ReasonPassMinutes => "reasonPassMinutes",
            LimitKey::BreatheSeconds => "breatheSeconds",
            LimitKey::MinReasonLength => "minReasonLength",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.as_str() == value)
    }

    pub fn range(self) -> (i64, i64) {
        match self {
            LimitKey::MaxMinutesPerPass => (0, 1440),
            LimitKey::MaxPassesPerDay => (0, 50),
            LimitKey::DailyMinutes => (0, 1440),
            LimitKey::ReasonPassMinutes => (1, 240),
            LimitKey::BreatheSeconds => (0, 300),
            LimitKey::MinReasonLength => (0, 500),
        }
    }
}

/// How generous one list is. `None` falls back to the matching default in
/// Settings, so a list only states what it changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListLimits {
    pub max_minutes_per_pass: Option<i64>,
    /// Passes per site or app per day.
    pub max_passes_per_day: Option<i64>,
    /// Minutes this list may hand out per day, across everything in it.
    pub daily_minutes: Option<i64>,
    pub reason_pass_minutes: Option<i64>,
    pub breathe_seconds: Option<i64>,
    pub min_reason_length: Option<i64>,
}

impl ListLimits {
    pub fn get(&self, key: LimitKey) -> Option<i64> {
        match key {
            LimitKey::MaxMinutesPerPass => self.max_minutes_per_pass,
            LimitKey::MaxPassesPerDay => self.max_passes_per_day,
            LimitKey::DailyMinutes => self.daily_minutes,
            LimitKey::ReasonPassMinutes => self.reason_pass_minutes,
            LimitKey::BreatheSeconds => self.breathe_seconds,
            LimitKey::MinReasonLength => self.min_reason_length,
        }
    }

    pub fn set(&mut self, key: LimitKey, value: Option<i64>) {
        let slot = match key {
            LimitKey::MaxMinutesPerPass => &mut self.max_minutes_per_pass,
            LimitKey::MaxPassesPerDay => &mut self.max_passes_per_day,
            LimitKey::DailyMinutes => &mut self.daily_minutes,
            LimitKey::ReasonPassMinutes => &mut self.reason_pass_minutes,
            LimitKey::BreatheSeconds => &mut self.breathe_seconds,
            LimitKey::MinReasonLength => &mut self.min_reason_length,
        };
        *slot = value;
    }
}

/// Clamps a limit to its range, as the TypeScript `sanitizeLimits` does.
pub fn clamp_limit(key: LimitKey, value: f64) -> i64 {
    let (min, max) = key.range();
    clamp_round(value, min, max)
}

/// Lenient on shape, strict on range: anything unusable becomes "use the default".
pub fn sanitize_limits(value: &Value) -> ListLimits {
    let mut out = ListLimits::default();
    if let Some(raw) = record(value) {
        for key in LimitKey::ALL {
            if let Some(n) = num_of(raw, key.as_str()) {
                out.set(key, Some(clamp_limit(key, n)));
            }
        }
    }
    out
}

/// The limits actually in force for a list, after falling back to the defaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveLimits {
    pub max_minutes_per_pass: i64,
    pub max_passes_per_day: i64,
    pub daily_minutes: i64,
    pub reason_pass_minutes: i64,
    pub breathe_seconds: i64,
    pub min_reason_length: i64,
}

impl EffectiveLimits {
    pub fn get(&self, key: LimitKey) -> i64 {
        match key {
            LimitKey::MaxMinutesPerPass => self.max_minutes_per_pass,
            LimitKey::MaxPassesPerDay => self.max_passes_per_day,
            LimitKey::DailyMinutes => self.daily_minutes,
            LimitKey::ReasonPassMinutes => self.reason_pass_minutes,
            LimitKey::BreatheSeconds => self.breathe_seconds,
            LimitKey::MinReasonLength => self.min_reason_length,
        }
    }
}

pub fn effective_limits(list: Option<&BlockList>, policy: &InterventionPolicy) -> EffectiveLimits {
    let own = list.map(|l| l.limits).unwrap_or_default();
    EffectiveLimits {
        max_minutes_per_pass: own.max_minutes_per_pass.unwrap_or(policy.max_minutes_per_pass),
        max_passes_per_day: own.max_passes_per_day.unwrap_or(policy.max_passes_per_site_per_day),
        daily_minutes: own.daily_minutes.unwrap_or(policy.daily_total_minutes),
        reason_pass_minutes: own.reason_pass_minutes.unwrap_or(policy.reason_pass_minutes),
        breathe_seconds: own.breathe_seconds.unwrap_or(policy.breathe_seconds),
        min_reason_length: own.min_reason_length.unwrap_or(policy.min_reason_length),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockList {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub rules: Vec<BlockRule>,
    pub schedule: Schedule,
    pub intervention_mode: InterventionMode,
    /// Instructions that apply only to this list, on top of the global ones.
    pub instructions: String,
    /// Overrides of the default limits. `None` fields inherit.
    pub limits: ListLimits,
    /// Omitted when `entry`, so files from before it existed read and write unchanged.
    #[serde(default, skip_serializing_if = "PassScope::is_entry")]
    pub pass_scope: PassScope,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockPageConfig {
    pub title: String,
    pub message: String,
}

pub const DEFAULT_BLOCK_PAGE_TITLE: &str = "Not right now";
pub const DEFAULT_BLOCK_PAGE_MESSAGE: &str =
    "This site is on your block list. Get back to what you were doing.";

impl Default for BlockPageConfig {
    fn default() -> Self {
        BlockPageConfig { title: DEFAULT_BLOCK_PAGE_TITLE.into(), message: DEFAULT_BLOCK_PAGE_MESSAGE.into() }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlocklistConfig {
    /// Master switch. Gates every blocking path.
    pub enabled: bool,
    /// Whether the system proxy is currently pointed at our PAC file.
    pub system_proxy_enabled: bool,
    pub lists: Vec<BlockList>,
    pub block_page: BlockPageConfig,
    pub policy: InterventionPolicy,
}

pub fn create_default_config() -> BlocklistConfig {
    BlocklistConfig {
        enabled: false,
        system_proxy_enabled: false,
        lists: vec![BlockList {
            id: new_id(),
            name: "Distractions".into(),
            enabled: true,
            rules: vec![BlockRule {
                id: new_id(),
                kind: RuleKind::Domain,
                effect: None,
                value: "example.com".into(),
                label: None,
            }],
            schedule: Schedule::default(),
            intervention_mode: InterventionMode::Block,
            instructions: String::new(),
            limits: ListLimits::default(),
            pass_scope: PassScope::Entry,
        }],
        block_page: BlockPageConfig::default(),
        policy: InterventionPolicy::default(),
    }
}

fn id_or_new(map: &serde_json::Map<String, Value>) -> String {
    match str_of(map, "id") {
        Some(id) if !id.is_empty() => id.to_string(),
        _ => new_id(),
    }
}

pub fn sanitize_rules(value: &Value, legacy_domains: &Value) -> Vec<BlockRule> {
    if let Some(entries) = value.as_array() {
        return entries
            .iter()
            .filter_map(|entry| {
                let map = record(entry)?;
                let kind = RuleKind::parse(str_of(map, "kind")?)?;
                let raw = str_of(map, "value")?;
                if raw.trim().is_empty() {
                    return None;
                }
                // A regular expression is case-sensitive to write (\D is not \d); it matches case-insensitively.
                let value = if kind == RuleKind::Pattern { raw.trim().to_string() } else { raw.trim().to_lowercase() };
                Some(BlockRule {
                    id: id_or_new(map),
                    kind,
                    effect: (str_of(map, "effect") == Some("allow")).then_some(RuleEffect::Allow),
                    value,
                    label: str_of(map, "label").filter(|l| !l.is_empty()).map(str::to_string),
                })
            })
            .collect();
    }
    // Config written before rule kinds existed stored a plain domain list.
    if let Some(domains) = legacy_domains.as_array() {
        return domains
            .iter()
            .filter_map(|d| d.as_str())
            .filter(|d| !d.trim().is_empty())
            .map(|d| BlockRule {
                id: new_id(),
                kind: RuleKind::Domain,
                effect: None,
                value: d.trim().to_lowercase(),
                label: None,
            })
            .collect();
    }
    vec![]
}

pub fn sanitize_windows(value: &Value) -> Vec<ScheduleWindow> {
    let Some(entries) = value.as_array() else { return vec![] };
    entries
        .iter()
        .filter_map(|entry| {
            let map = record(entry)?;
            let start = str_of(map, "start")?;
            let end = str_of(map, "end")?;
            parse_time_of_day(start)?;
            parse_time_of_day(end)?;
            let days: BTreeSet<i64> = map
                .get("days")
                .and_then(Value::as_array)
                .map(|days| {
                    days.iter()
                        .filter_map(Value::as_f64)
                        .filter(|d| *d >= 0.0 && *d <= 6.0 && d.fract() == 0.0)
                        .map(|d| d as i64)
                        .collect()
                })
                .unwrap_or_default();
            if days.is_empty() {
                return None;
            }
            Some(ScheduleWindow {
                id: id_or_new(map),
                days: days.into_iter().collect(),
                start: start.to_string(),
                end: end.to_string(),
            })
        })
        .collect()
}

pub fn sanitize_schedule(value: &Value) -> Schedule {
    let Some(map) = record(value) else { return Schedule::default() };
    let mode = match str_of(map, "mode") {
        Some("during") => ScheduleMode::During,
        Some("outside") => ScheduleMode::Outside,
        _ => ScheduleMode::Always,
    };
    Schedule { mode, windows: sanitize_windows(map.get("windows").unwrap_or(&Value::Null)) }
}

pub fn sanitize_mode(value: Option<&Value>, fallback: InterventionMode) -> InterventionMode {
    value.and_then(Value::as_str).and_then(InterventionMode::parse).unwrap_or(fallback)
}

fn sanitize_number(map: &serde_json::Map<String, Value>, key: &str, fallback: i64, min: i64, max: i64) -> i64 {
    num_of(map, key).map(|n| clamp_round(n, min, max)).unwrap_or(fallback)
}

pub fn sanitize_policy(value: &Value) -> InterventionPolicy {
    let d = InterventionPolicy::default();
    let Some(map) = record(value) else { return d };
    InterventionPolicy {
        // Minimum 0, not 1: 0 is NO_LIMIT, and clamping it to 1 would turn "no
        // ceiling" into a one-minute ceiling on the next load.
        max_minutes_per_pass: sanitize_number(map, "maxMinutesPerPass", d.max_minutes_per_pass, 0, 1440),
        max_passes_per_site_per_day: sanitize_number(map, "maxPassesPerSitePerDay", d.max_passes_per_site_per_day, 0, 50),
        daily_total_minutes: sanitize_number(map, "dailyTotalMinutes", d.daily_total_minutes, 0, 1440),
        reason_pass_minutes: sanitize_number(map, "reasonPassMinutes", d.reason_pass_minutes, 1, 240),
        breathe_seconds: sanitize_number(map, "breatheSeconds", d.breathe_seconds, 0, 300),
        min_reason_length: sanitize_number(map, "minReasonLength", d.min_reason_length, 0, 500),
        default_mode: sanitize_mode(map.get("defaultMode"), d.default_mode),
        house_rules: str_of(map, "houseRules").unwrap_or("").to_string(),
        custom_instructions: str_of(map, "customInstructions")
            .map(|s| slice_chars(s, MAX_CUSTOM_INSTRUCTIONS))
            .unwrap_or_default(),
        always_blocked_windows: sanitize_windows(map.get("alwaysBlockedWindows").unwrap_or(&Value::Null)),
        heads_up_minutes: sanitize_number(
            map,
            "headsUpMinutes",
            d.heads_up_minutes,
            crate::heads_up::HEADS_UP_RANGE.0,
            crate::heads_up::HEADS_UP_RANGE.1,
        ),
    }
}

pub fn sanitize_config(value: &Value) -> BlocklistConfig {
    let fallback = create_default_config();
    let Some(map) = record(value) else { return fallback };

    let lists = match map.get("lists").and_then(Value::as_array) {
        Some(entries) => entries
            .iter()
            .filter_map(|entry| {
                let list = record(entry)?;
                let name = str_of(list, "name").map(str::trim).unwrap_or("");
                if name.is_empty() {
                    return None;
                }
                let null = Value::Null;
                Some(BlockList {
                    id: id_or_new(list),
                    name: name.to_string(),
                    enabled: list.get("enabled") != Some(&Value::Bool(false)),
                    rules: sanitize_rules(list.get("rules").unwrap_or(&null), list.get("domains").unwrap_or(&null)),
                    schedule: sanitize_schedule(list.get("schedule").unwrap_or(&null)),
                    intervention_mode: sanitize_mode(list.get("interventionMode"), InterventionMode::Block),
                    instructions: str_of(list, "instructions")
                        .map(|s| slice_chars(s, MAX_CUSTOM_INSTRUCTIONS))
                        .unwrap_or_default(),
                    limits: sanitize_limits(list.get("limits").unwrap_or(&null)),
                    pass_scope: str_of(list, "passScope").and_then(PassScope::parse).unwrap_or_default(),
                })
            })
            .collect(),
        None => fallback.lists,
    };

    let page = map.get("blockPage").and_then(record);
    let title = page.and_then(|p| str_of(p, "title")).map(str::trim).unwrap_or("");
    let message = page.and_then(|p| str_of(p, "message")).map(str::trim).unwrap_or("");

    BlocklistConfig {
        enabled: bool_of(map, "enabled") == Some(true),
        system_proxy_enabled: bool_of(map, "systemProxyEnabled") == Some(true),
        lists,
        block_page: BlockPageConfig {
            title: if title.is_empty() { DEFAULT_BLOCK_PAGE_TITLE.into() } else { title.into() },
            message: if message.is_empty() { DEFAULT_BLOCK_PAGE_MESSAGE.into() } else { message.into() },
        },
        policy: sanitize_policy(map.get("policy").unwrap_or(&Value::Null)),
    }
}
