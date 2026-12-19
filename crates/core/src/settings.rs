//! One change to an app-wide setting, and the rules for applying it. Each
//! clamp and derived field lives in the branch that writes the field, so the
//! settings screens and the agent cannot disagree about what a value means.
//! AI providers and their keys are deliberately not here: a key must never pass
//! through anything an agent can read.

use serde::{Deserialize, Serialize};

use crate::heads_up::HEADS_UP_RANGE;
use crate::json::{clamp_round, js_round, slice_chars};
use crate::list::sorted_days;
use crate::model::{
    clamp_limit, BlockPageConfig, BlocklistConfig, InterventionMode, LimitKey, DEFAULT_BLOCK_PAGE_TITLE,
    MAX_CUSTOM_INSTRUCTIONS,
};
use crate::schedule::ScheduleWindow;
use crate::summaries::{describe_limit_value, describe_minutes, describe_window, limit_label, mode_words};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SettingEdit {
    SetBlocking { enabled: bool },
    SetSystemProxy { enabled: bool },
    PauseAll {
        minutes: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    ResumeBlocking,
    SetAlwaysBlockedWindows { windows: Vec<ScheduleWindow> },
    SetDefaultMode { mode: InterventionMode },
    SetDefaultLimit { key: LimitKey, value: f64 },
    SetHouseRules { text: String },
    /// Minutes of warning before a scheduled list starts; 0 turns it off.
    SetHeadsUpMinutes { minutes: f64 },
    SetExtraInstructions { text: String },
    SetBlockPage {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
}

/// The longest a pause may run. Anything longer is a list setting, not a pause.
pub const MAX_PAUSE_MINUTES: i64 = 720;

impl SettingEdit {
    /// Pausing and resuming write passes, not the config.
    pub fn is_config_edit(&self) -> bool {
        !matches!(self, SettingEdit::PauseAll { .. } | SettingEdit::ResumeBlocking)
    }
}

fn set_default(config: &mut BlocklistConfig, key: LimitKey, value: i64) {
    let p = &mut config.policy;
    match key {
        LimitKey::MaxMinutesPerPass => p.max_minutes_per_pass = value,
        LimitKey::MaxPassesPerDay => p.max_passes_per_site_per_day = value,
        LimitKey::DailyMinutes => p.daily_total_minutes = value,
        LimitKey::ReasonPassMinutes => p.reason_pass_minutes = value,
        LimitKey::BreatheSeconds => p.breathe_seconds = value,
        LimitKey::MinReasonLength => p.min_reason_length = value,
    }
}

/// Applies a config-backed edit. Pause and resume return the config unchanged;
/// the app writes a pass for those instead (see `commands::executor`).
pub fn apply_setting_edit(config: &BlocklistConfig, edit: &SettingEdit) -> BlocklistConfig {
    let mut next = config.clone();
    match edit {
        SettingEdit::SetBlocking { enabled } => {
            next.enabled = *enabled;
            // Blocking off must take the system proxy with it. Leaving the proxy on
            // would keep routing every request through us while blocking nothing.
            if !enabled {
                next.system_proxy_enabled = false;
            }
        }
        SettingEdit::SetSystemProxy { enabled } => next.system_proxy_enabled = *enabled,
        SettingEdit::SetAlwaysBlockedWindows { windows } => {
            next.policy.always_blocked_windows = windows
                .iter()
                .map(|w| ScheduleWindow { days: sorted_days(&w.days), ..w.clone() })
                .collect();
        }
        SettingEdit::SetDefaultMode { mode } => next.policy.default_mode = *mode,
        // Minimum 0 for the caps: 0 is NO_LIMIT, and clamping it to 1 would turn
        // "no ceiling" into a one-minute ceiling.
        SettingEdit::SetDefaultLimit { key, value } => set_default(&mut next, *key, clamp_limit(*key, *value)),
        SettingEdit::SetHouseRules { text } => next.policy.house_rules = text.trim().to_string(),
        SettingEdit::SetHeadsUpMinutes { minutes } => {
            next.policy.heads_up_minutes = clamp_round(*minutes, HEADS_UP_RANGE.0, HEADS_UP_RANGE.1)
        }
        SettingEdit::SetExtraInstructions { text } => {
            next.policy.custom_instructions = slice_chars(text.trim(), MAX_CUSTOM_INSTRUCTIONS)
        }
        SettingEdit::SetBlockPage { title, message } => {
            // A blank title falls back to the default; a blank message is allowed.
            let title = title.as_deref().map(str::trim).unwrap_or(&config.block_page.title).to_string();
            let message = message.as_deref().map(str::trim).unwrap_or(&config.block_page.message).to_string();
            next.block_page = BlockPageConfig {
                title: if title.is_empty() { DEFAULT_BLOCK_PAGE_TITLE.into() } else { title },
                message,
            };
        }
        SettingEdit::PauseAll { .. } | SettingEdit::ResumeBlocking => {}
    }
    next
}

fn on_off(enabled: bool) -> &'static str {
    if enabled { "on" } else { "off" }
}

/// One line for the action log.
pub fn describe_setting_edit(edit: &SettingEdit) -> String {
    match edit {
        SettingEdit::SetBlocking { enabled } => format!("Turned blocking {}.", on_off(*enabled)),
        SettingEdit::SetSystemProxy { enabled } => format!("Turned the system proxy {}.", on_off(*enabled)),
        SettingEdit::PauseAll { minutes, .. } => format!("Paused blocking for {}.", describe_minutes(js_round(*minutes))),
        SettingEdit::ResumeBlocking => "Resumed blocking.".into(),
        SettingEdit::SetAlwaysBlockedWindows { windows } => {
            if windows.is_empty() {
                "Cleared the always-blocked hours.".into()
            } else {
                let described: Vec<String> = windows.iter().map(describe_window).collect();
                format!("Always-blocked hours → {}.", described.join("; "))
            }
        }
        SettingEdit::SetDefaultMode { mode } => format!("Default for new lists → {}.", mode_words(*mode)),
        SettingEdit::SetDefaultLimit { key, value } => {
            let value = clamp_limit(*key, *value);
            format!("Default {} → {}.", limit_label(*key), describe_limit_value(*key, Some(value as f64)))
        }
        SettingEdit::SetHeadsUpMinutes { minutes } => match clamp_round(*minutes, HEADS_UP_RANGE.0, HEADS_UP_RANGE.1) {
            0 => "No heads-up before scheduled blocks.".into(),
            m => format!("Heads-up {m} min before a scheduled block starts."),
        },
        SettingEdit::SetHouseRules { text } => {
            if text.trim().is_empty() { "Cleared the house rules.".into() } else { "Updated the house rules.".into() }
        }
        SettingEdit::SetExtraInstructions { text } => {
            if text.trim().is_empty() {
                "Cleared the negotiator's extra instructions.".into()
            } else {
                "Updated the negotiator's extra instructions.".into()
            }
        }
        SettingEdit::SetBlockPage { .. } => "Updated the block screen.".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::create_default_config;

    #[test]
    fn blocking_off_takes_the_proxy_with_it() {
        let mut config = create_default_config();
        config.enabled = true;
        config.system_proxy_enabled = true;
        let next = apply_setting_edit(&config, &SettingEdit::SetBlocking { enabled: false });
        assert!(!next.enabled && !next.system_proxy_enabled);
        let next = apply_setting_edit(&next, &SettingEdit::SetBlocking { enabled: true });
        assert!(next.enabled && !next.system_proxy_enabled);
    }

    #[test]
    fn default_limits_clamp_but_keep_zero() {
        let config = create_default_config();
        let next = apply_setting_edit(&config, &SettingEdit::SetDefaultLimit { key: LimitKey::DailyMinutes, value: 0.0 });
        assert_eq!(next.policy.daily_total_minutes, 0);
        let next = apply_setting_edit(&config, &SettingEdit::SetDefaultLimit { key: LimitKey::MaxPassesPerDay, value: 80.4 });
        assert_eq!(next.policy.max_passes_per_site_per_day, 50);
        let next = apply_setting_edit(&config, &SettingEdit::SetDefaultLimit { key: LimitKey::ReasonPassMinutes, value: 0.0 });
        assert_eq!(next.policy.reason_pass_minutes, 1);
    }

    #[test]
    fn block_page_blank_title_falls_back() {
        let config = create_default_config();
        let next = apply_setting_edit(&config, &SettingEdit::SetBlockPage { title: Some("  ".into()), message: Some(" ".into()) });
        assert_eq!(next.block_page.title, DEFAULT_BLOCK_PAGE_TITLE);
        assert_eq!(next.block_page.message, "");
    }

    #[test]
    fn instructions_trimmed_and_bounded() {
        let config = create_default_config();
        let next = apply_setting_edit(&config, &SettingEdit::SetExtraInstructions { text: format!(" {} ", "y".repeat(2500)) });
        assert_eq!(next.policy.custom_instructions.len(), MAX_CUSTOM_INSTRUCTIONS);
        let next = apply_setting_edit(&config, &SettingEdit::SetHouseRules { text: "  be strict ".into() });
        assert_eq!(next.policy.house_rules, "be strict");
    }

    #[test]
    fn always_blocked_days_sorted() {
        let config = create_default_config();
        let w = ScheduleWindow { id: "a".into(), days: vec![6, 0, 6], start: "22:00".into(), end: "07:00".into() };
        let next = apply_setting_edit(&config, &SettingEdit::SetAlwaysBlockedWindows { windows: vec![w] });
        assert_eq!(next.policy.always_blocked_windows[0].days, vec![0, 6]);
    }
}
