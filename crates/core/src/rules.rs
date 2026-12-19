//! A list's rules, and the rules about them.
//!
//! Every value is canonicalised on the way in, so the same site typed two ways
//! collapses to one entry, and the set is kept sorted. Canonicalising an already
//! canonical value returns it unchanged. Input that cannot be a rule errors
//! with a message fit for the user; the command validator calls
//! `normalize_rule_value` first so that never happens mid-command.

use url::Url;

use crate::ids::new_id;
use crate::model::{BlockRule, RuleEffect, RuleKind};
use crate::pattern::{canonicalize_url, hostname, normalize_pattern_rule};

const MIN_TEXT_RULE_LENGTH: usize = 2;

pub(crate) fn strip_scheme(value: &str) -> Option<&str> {
    let idx = value.find("://")?;
    let scheme = &value[..idx];
    let mut chars = scheme.chars();
    let ok = chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c));
    ok.then(|| &value[idx + 3..])
}

pub(crate) fn is_domain_shape(value: &str) -> bool {
    let labels: Vec<&str> = value.split('.').collect();
    labels.len() >= 2
        && labels
            .iter()
            .all(|l| !l.is_empty() && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
}

/// Turns anything the user might paste (`https://www.Example.com/path?x=1`) into
/// the bare host we store and match against.
pub fn normalize_domain(input: &str) -> Result<String, String> {
    let lower = input.trim().to_lowercase();
    if lower.is_empty() {
        return Err("Enter a website to block.".into());
    }
    let mut value = strip_scheme(&lower).unwrap_or(&lower);
    value = value.split('/').next().unwrap_or("");
    value = value.split('?').next().unwrap_or("");
    value = value.split('#').next().unwrap_or("");
    value = value.rsplit('@').next().unwrap_or("");
    value = value.split(':').next().unwrap_or("");
    let value = value.strip_prefix("www.").unwrap_or(value);
    let value = value.strip_suffix('.').unwrap_or(value);
    if !is_domain_shape(value) {
        return Err(format!("\"{}\" does not look like a website address.", input.trim()));
    }
    Ok(value.to_string())
}

pub fn normalize_url_rule(input: &str) -> Result<String, String> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err("Enter a full web address to block.".into());
    }
    let with_scheme = if strip_scheme(raw).is_some() { raw.to_string() } else { format!("https://{raw}") };
    let parsed = Url::parse(&with_scheme).map_err(|_| format!("\"{raw}\" is not a valid web address."))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http and https addresses can be blocked.".into());
    }
    if !hostname(&parsed).contains('.') {
        return Err(format!("\"{raw}\" is not a valid web address."));
    }
    Ok(canonicalize_url(&parsed))
}

pub fn normalize_app_rule(input: &str) -> Result<String, String> {
    let value = input.trim().to_lowercase();
    if value.is_empty() {
        return Err("Choose an app to block.".into());
    }
    let mut chars = value.chars();
    let first_ok = chars.next().is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    let rest_ok = chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c));
    if !first_ok || !rest_ok || !value.contains('.') {
        return Err(format!("\"{}\" is not a bundle identifier.", input.trim()));
    }
    Ok(value)
}

pub fn normalize_text_rule(input: &str) -> Result<String, String> {
    let value = input.trim().to_lowercase();
    if value.encode_utf16().count() < MIN_TEXT_RULE_LENGTH {
        return Err(format!("Enter at least {MIN_TEXT_RULE_LENGTH} characters to match."));
    }
    Ok(value)
}

pub fn normalize_rule_value(kind: RuleKind, input: &str) -> Result<String, String> {
    match kind {
        RuleKind::Domain => normalize_domain(input),
        RuleKind::Url => normalize_url_rule(input),
        RuleKind::Text => normalize_text_rule(input),
        RuleKind::Pattern => normalize_pattern_rule(input),
        RuleKind::App => normalize_app_rule(input),
    }
}

fn sort_rules(rules: &mut [BlockRule]) {
    rules.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.value.cmp(&b.value)));
}

fn make_rule(id: String, kind: RuleKind, value: String, label: Option<&str>, effect: RuleEffect) -> BlockRule {
    let label = label.map(str::trim).filter(|l| !l.is_empty()).map(str::to_string);
    BlockRule { id, kind, effect: (effect == RuleEffect::Allow).then_some(RuleEffect::Allow), value, label }
}

/// Adds a rule from raw input. Unchanged when the value is already there —
/// whether it blocks or allows; a value is one rule, with one effect.
pub fn add_rule(
    rules: &[BlockRule],
    kind: RuleKind,
    raw: &str,
    label: Option<&str>,
    effect: RuleEffect,
    make_id: &mut dyn FnMut() -> String,
) -> Result<Vec<BlockRule>, String> {
    let value = normalize_rule_value(kind, raw)?;
    if rules.iter().any(|r| r.kind == kind && r.value == value) {
        return Ok(rules.to_vec());
    }
    let mut out = rules.to_vec();
    out.push(make_rule(make_id(), kind, value, label, effect));
    sort_rules(&mut out);
    Ok(out)
}

/// Changes a rule in place, keeping its id. When the new value is already
/// another rule the two collapse into that one. `effect` left out keeps the
/// rule's own.
pub fn update_rule(
    rules: &[BlockRule],
    rule_id: &str,
    kind: RuleKind,
    raw: &str,
    label: Option<&str>,
    effect: Option<RuleEffect>,
) -> Result<Vec<BlockRule>, String> {
    let Some(current) = rules.iter().find(|r| r.id == rule_id) else { return Ok(rules.to_vec()) };
    let value = normalize_rule_value(kind, raw)?;
    let effect = effect.or(current.effect).unwrap_or(RuleEffect::Block);
    let next = make_rule(current.id.clone(), kind, value.clone(), label, effect);
    if &next == current {
        return Ok(rules.to_vec());
    }
    let others: Vec<BlockRule> = rules.iter().filter(|r| r.id != rule_id).cloned().collect();
    if others.iter().any(|r| r.kind == kind && r.value == value) {
        return Ok(others);
    }
    let mut out = others;
    out.push(next);
    sort_rules(&mut out);
    Ok(out)
}

pub fn remove_rule(rules: &[BlockRule], rule_id: &str) -> Vec<BlockRule> {
    rules.iter().filter(|r| r.id != rule_id).cloned().collect()
}

/// The rule `raw` would collide with, once canonical; `None` for new or invalid input.
pub fn find_rule<'a>(rules: &'a [BlockRule], kind: RuleKind, raw: &str) -> Option<&'a BlockRule> {
    let value = normalize_rule_value(kind, raw).ok()?;
    rules.iter().find(|r| r.kind == kind && r.value == value)
}

pub fn has_rule(rules: &[BlockRule], kind: RuleKind, raw: &str) -> bool {
    find_rule(rules, kind, raw).is_some()
}

pub fn default_make_id() -> impl FnMut() -> String {
    new_id
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domains() {
        assert_eq!(normalize_domain("https://www.Example.com/path?x=1").unwrap(), "example.com");
        assert_eq!(normalize_domain("user@news.example.com:8080").unwrap(), "news.example.com");
        assert!(normalize_domain("localhost").is_err());
        assert!(normalize_domain("").is_err());
    }

    #[test]
    fn urls() {
        assert_eq!(normalize_url_rule("www.example.com/a/").unwrap(), "example.com/a");
        assert_eq!(normalize_url_rule("http://example.com/a?b=1").unwrap(), "example.com/a?b=1");
        assert!(normalize_url_rule("ftp://example.com").is_err());
        assert!(normalize_url_rule("intranet").is_err());
    }

    #[test]
    fn apps_and_text() {
        assert_eq!(normalize_app_rule("com.hnc.Discord").unwrap(), "com.hnc.discord");
        assert!(normalize_app_rule("Discord").is_err());
        assert!(normalize_text_rule("a").is_err());
        assert_eq!(normalize_text_rule(" Shorts ").unwrap(), "shorts");
    }

    #[test]
    fn add_update_remove() {
        let mut n = 0;
        let mut ids = || {
            n += 1;
            format!("id{n}")
        };
        let rules = add_rule(&[], RuleKind::Domain, "https://youtube.com", None, RuleEffect::Block, &mut ids).unwrap();
        let same = add_rule(&rules, RuleKind::Domain, "www.youtube.com", None, RuleEffect::Allow, &mut ids).unwrap();
        assert_eq!(same, rules);
        let rules = add_rule(&rules, RuleKind::App, "com.a.b", Some(" B "), RuleEffect::Block, &mut ids).unwrap();
        assert_eq!(rules[0].kind, RuleKind::App);
        assert_eq!(rules[0].label.as_deref(), Some("B"));
        let updated = update_rule(&rules, &rules[1].id, RuleKind::Domain, "vimeo.com", None, None).unwrap();
        assert!(updated.iter().any(|r| r.value == "vimeo.com" && r.id == rules[1].id));
        let collapsed = update_rule(&updated, &rules[1].id, RuleKind::App, "com.a.b", None, None).unwrap();
        assert_eq!(collapsed.len(), 1);
        assert_eq!(remove_rule(&collapsed, &collapsed[0].id).len(), 0);
    }
}
