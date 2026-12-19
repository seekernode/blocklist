//! Reading the data files. Every loader is lenient: unusable entries are dropped, never an error. Save with
//! `serde_json::to_value`; the shapes round-trip.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::breaks::{sanitize_break_log, sanitize_break_settings, BreakRecord, BreakSettings};
use crate::commands::{sanitize_actions, ActionRecord};
use crate::model::{sanitize_config, BlocklistConfig};
use crate::passes::{sanitize_grants, Grant};

pub const CONFIG_FILE: &str = "blocklist.json";
pub const GRANTS_FILE: &str = "grants.json";
pub const BREAKS_FILE: &str = "breaks.json";
pub const ACTIONS_FILE: &str = "actions.json";
pub const AI_PROVIDERS_FILE: &str = "ai-providers.json";

pub fn config_from_json(value: &Value) -> BlocklistConfig {
    sanitize_config(value)
}

pub fn grants_from_json(value: &Value, now_ms: i64) -> Vec<Grant> {
    sanitize_grants(value, now_ms)
}

pub fn actions_from_json(value: &Value) -> Vec<ActionRecord> {
    sanitize_actions(value)
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct BreakFile {
    pub settings: BreakSettings,
    pub log: Vec<BreakRecord>,
}

pub fn breaks_from_json(value: &Value) -> BreakFile {
    let null = Value::Null;
    let map = value.as_object();
    BreakFile {
        settings: sanitize_break_settings(map.and_then(|m| m.get("settings")).unwrap_or(&null)),
        log: sanitize_break_log(map.and_then(|m| m.get("log")).unwrap_or(&null)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A folder of real data files, from `BLOCKLIST_REAL_DATA=<dir>`. Skipped when unset.
    fn data_dir() -> Option<PathBuf> {
        let dir = std::env::var_os("BLOCKLIST_REAL_DATA").map(PathBuf::from)?;
        dir.join(CONFIG_FILE).exists().then_some(dir)
    }

    fn read(dir: &std::path::Path, file: &str) -> Value {
        serde_json::from_str(&std::fs::read_to_string(dir.join(file)).unwrap()).unwrap()
    }

    #[test]
    fn pass_scope_defaults_to_entry_and_is_only_written_when_list() {
        let raw = serde_json::json!({ "lists": [{ "name": "Old" }, { "name": "Whole", "passScope": "list" }] });
        let config = config_from_json(&raw);
        assert_eq!(config.lists[0].pass_scope, crate::model::PassScope::Entry);
        assert_eq!(config.lists[1].pass_scope, crate::model::PassScope::List);
        let written = serde_json::to_value(&config).unwrap();
        assert!(written["lists"][0].get("passScope").is_none());
        assert_eq!(written["lists"][1]["passScope"], "list");
    }

    #[test]
    fn real_files_round_trip() {
        let Some(dir) = data_dir() else {
            eprintln!("no BLOCKLIST_REAL_DATA; skipping");
            return;
        };
        let raw = read(&dir, CONFIG_FILE);
        let config = config_from_json(&raw);
        assert!(!config.lists.is_empty());
        let again = config_from_json(&serde_json::to_value(&config).unwrap());
        assert_eq!(config, again);
        // Nothing on disk is dropped or rewritten: the sanitised file is the file,
        // bar fields added later, which load as their defaults.
        let mut loaded = serde_json::to_value(&config).unwrap();
        if raw["policy"].get("headsUpMinutes").is_none() {
            let added = loaded["policy"].as_object_mut().unwrap().remove("headsUpMinutes");
            assert_eq!(added, Some(Value::from(crate::heads_up::DEFAULT_HEADS_UP_MINUTES)));
        }
        assert_eq!(loaded, raw, "blocklist.json changed on load");

        // Far future so nothing ages out, then the past so the history window holds.
        let grants_raw = read(&dir, GRANTS_FILE);
        let grants = grants_from_json(&grants_raw, 0);
        assert_eq!(grants.len(), grants_raw.as_array().unwrap().len());
        assert_eq!(grants_from_json(&serde_json::to_value(&grants).unwrap(), 0), grants);

        let breaks_raw = read(&dir, BREAKS_FILE);
        let breaks = breaks_from_json(&breaks_raw);
        assert_eq!(breaks_from_json(&serde_json::to_value(&breaks).unwrap()), breaks);
        // Fields added later load as their defaults and nothing else changes.
        let mut settings = serde_json::to_value(&breaks.settings).unwrap();
        let newer = [
            ("awayAfterSeconds", Value::from(crate::breaks::DEFAULT_AWAY_AFTER_SECONDS)),
            ("softEye", Value::from(false)),
            ("warnSeconds", serde_json::json!({ "eye": 10, "long": 30 })),
        ];
        for (key, default) in newer {
            if breaks_raw["settings"].get(key).is_none() {
                assert_eq!(settings.as_object_mut().unwrap().remove(key), Some(default), "{key}");
            }
        }
        assert_eq!(settings, breaks_raw["settings"], "break settings changed on load");

        let actions_raw = read(&dir, ACTIONS_FILE);
        let actions = actions_from_json(&actions_raw);
        assert_eq!(actions.len(), actions_raw.as_array().unwrap().len());
        assert_eq!(serde_json::to_value(&actions).unwrap(), actions_raw);
    }
}
