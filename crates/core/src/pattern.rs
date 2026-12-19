//! The canonical form of a web address, and pattern rules: a wildcard like
//! `*.reddit.com` or `reddit.com/r/*`, or a regular expression between slashes
//! like `/reddit\.com\/r\/(funny|pics)/`.
//!
//! - A wildcard without a `/` is matched against the host alone (without
//!   `www.`), so `*.reddit.com` is any subdomain and `reddit.*` any ending.
//! - A wildcard with a `/` is matched against the whole canonical address —
//!   host, path, query — so `youtube.com/shorts*` is every Short. Either way it
//!   must match all of it; `*` alone is every website. Loopback addresses are
//!   never blocked (see `decision.rs`), so the block screen stays reachable.
//! - A regular expression is searched for, case-insensitively, in the address
//!   as the browser shows it and in its canonical form.

use std::collections::HashMap;
use std::sync::Mutex;

use fancy_regex::Regex;
use url::Url;

pub const MAX_PATTERN_LENGTH: usize = 300;

/// The pattern that blocks every website.
pub const EVERY_WEBSITE: &str = "*";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Address {
    /// Lowercase, without `www.` or a trailing dot.
    pub host: String,
    /// `canonicalize_url` of the address.
    pub canonical: String,
    /// As the browser reported it.
    pub href: String,
}

fn strip_www(host: &str) -> &str {
    host.strip_prefix("www.").unwrap_or(host)
}

/// Lowercase host without `www.` or a trailing dot.
pub fn clean_host(host: &str) -> String {
    let lower = host.to_lowercase();
    let no_www = strip_www(&lower);
    no_www.strip_suffix('.').unwrap_or(no_www).to_string()
}

/// JavaScript's `URL.hostname`: IPv6 hosts keep their brackets.
pub fn hostname(url: &Url) -> String {
    match url.host() {
        Some(url::Host::Ipv6(addr)) => format!("[{addr}]"),
        Some(host) => host.to_string(),
        None => String::new(),
    }
}

/// Canonical form of a full address: host without `www.`, path without a
/// trailing slash, query preserved, scheme and fragment dropped. Dropping the
/// scheme means one rule covers both http and https.
pub fn canonicalize_url(url: &Url) -> String {
    let host = clean_host(&hostname(url));
    let path = url.path().trim_end_matches('/');
    let search = match url.query() {
        Some(q) if !q.is_empty() => format!("?{q}"),
        _ => String::new(),
    };
    format!("{host}{path}{search}")
}

/// `/body/flags`, as the TypeScript `REGEX_FORM`.
fn regex_form(value: &str) -> Option<&str> {
    let rest = value.strip_prefix('/')?;
    let slash = rest.rfind('/')?;
    let (body, flags) = (&rest[..slash], &rest[slash + 1..]);
    if body.is_empty() || !flags.bytes().all(|b| b.is_ascii_lowercase()) {
        return None;
    }
    Some(body)
}

pub fn is_regex_pattern(value: &str) -> bool {
    regex_form(value.trim()).is_some()
}

fn strip_scheme(value: &str) -> &str {
    if let Some(idx) = value.find("://") {
        let scheme = &value[..idx];
        let mut chars = scheme.chars();
        if chars.next().is_some_and(|c| c.is_ascii_lowercase())
            && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "+.-".contains(c))
        {
            return &value[idx + 3..];
        }
    }
    value
}

/// Errors with a message fit for the user when the input can't be a pattern.
pub fn normalize_pattern_rule(input: &str) -> Result<String, String> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err("Enter a pattern to match.".into());
    }
    if raw.encode_utf16().count() > MAX_PATTERN_LENGTH {
        return Err(format!("Keep a pattern under {MAX_PATTERN_LENGTH} characters."));
    }
    if let Some(body) = regex_form(raw) {
        if let Err(error) = Regex::new(&format!("(?i){body}")) {
            return Err(format!("That regular expression doesn't work: {error}"));
        }
        return Ok(format!("/{body}/"));
    }

    let lower = raw.to_lowercase();
    let value = strip_www(strip_scheme(&lower)).to_string();
    if value.chars().any(char::is_whitespace) {
        return Err("A pattern can't contain spaces. Use * for anything in between.".into());
    }
    if !value.contains('*') {
        return Err(
            "Use * for the part that varies, like *.reddit.com, or write a regular expression between slashes."
                .into(),
        );
    }
    // `*.*`, `**` and the like all mean every website; store them one way.
    if value.chars().all(|c| c == '*' || c == '.') {
        return Ok(EVERY_WEBSITE.into());
    }
    Ok(value)
}

fn build(value: &str) -> Option<Regex> {
    if let Some(body) = regex_form(value) {
        return Regex::new(&format!("(?i){body}")).ok();
    }
    let escaped: Vec<String> = value.split('*').map(fancy_regex::escape).map(|c| c.into_owned()).collect();
    Regex::new(&format!("(?i)^{}$", escaped.join(".*"))).ok()
}

// The watcher checks every rule once a second; compile each pattern once.
static COMPILED: Mutex<Option<HashMap<String, Option<Regex>>>> = Mutex::new(None);

fn test(value: &str, haystack: &str) -> bool {
    let mut guard = COMPILED.lock().unwrap_or_else(|e| e.into_inner());
    let cache = guard.get_or_insert_with(HashMap::new);
    if !cache.contains_key(value) {
        if cache.len() >= 500 {
            cache.clear();
        }
        cache.insert(value.to_string(), build(value));
    }
    match cache.get(value) {
        Some(Some(regex)) => regex.is_match(haystack).unwrap_or(false),
        _ => false,
    }
}

/// Parses an address the way the matcher sees it; `None` for anything but http(s).
pub fn address_of(href: &str) -> Option<Address> {
    let parsed = Url::parse(href).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    Some(Address { host: clean_host(&hostname(&parsed)), canonical: canonicalize_url(&parsed), href: href.into() })
}

pub fn pattern_matches(value: &str, address: &Address) -> bool {
    if regex_form(value).is_some() {
        return test(value, &address.href) || test(value, &address.canonical);
    }
    test(value, if value.contains('/') { &address.canonical } else { &address.host })
}

/// For an https tunnel, where only the host is known. Path wildcards and
/// regular expressions are skipped: judging them on the host alone could block
/// a whole site for one of its pages.
pub fn pattern_matches_host(value: &str, host: &str) -> bool {
    if regex_form(value).is_some() || value.contains('/') {
        return false;
    }
    test(value, strip_www(host))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(href: &str) -> Address {
        address_of(href).unwrap()
    }

    #[test]
    fn normalizes_wildcards() {
        assert_eq!(normalize_pattern_rule("https://www.Reddit.com/r/*").unwrap(), "reddit.com/r/*");
        assert_eq!(normalize_pattern_rule("*.*").unwrap(), "*");
        assert_eq!(normalize_pattern_rule("**").unwrap(), "*");
        assert!(normalize_pattern_rule("reddit.com").is_err());
        assert!(normalize_pattern_rule("a * b").is_err());
        assert!(normalize_pattern_rule("").is_err());
    }

    #[test]
    fn normalizes_regexes() {
        assert_eq!(normalize_pattern_rule("/Reddit\\.com\\/r\\/(funny|pics)/i").unwrap(), "/Reddit\\.com\\/r\\/(funny|pics)/");
        assert!(normalize_pattern_rule("/(unclosed/").unwrap_err().starts_with("That regular expression doesn't work"));
    }

    #[test]
    fn host_wildcards_match_hosts() {
        assert!(pattern_matches("*.reddit.com", &addr("https://old.reddit.com/r/x")));
        assert!(!pattern_matches("*.reddit.com", &addr("https://reddit.com/")));
        assert!(pattern_matches("reddit.*", &addr("https://www.reddit.co.uk/")));
    }

    #[test]
    fn path_wildcards_match_the_canonical_address() {
        assert!(pattern_matches("youtube.com/shorts*", &addr("https://www.youtube.com/shorts/abc")));
        assert!(!pattern_matches("youtube.com/shorts*", &addr("https://www.youtube.com/watch?v=1")));
    }

    #[test]
    fn every_website() {
        assert!(pattern_matches("*", &addr("https://anything.example/")));
    }

    #[test]
    fn regexes_search_both_forms() {
        assert!(pattern_matches("/^https:\\/\\/www\\.reddit/", &addr("https://www.reddit.com/")));
        assert!(pattern_matches("/reddit\\.com\\/r\\/(funny|pics)/", &addr("https://www.reddit.com/r/FUNNY/")));
    }

    #[test]
    fn host_only_matching_skips_paths_and_regexes() {
        assert!(pattern_matches_host("*.reddit.com", "old.reddit.com"));
        assert!(!pattern_matches_host("reddit.com/r/*", "reddit.com"));
        assert!(!pattern_matches_host("/reddit/", "reddit.com"));
    }

    #[test]
    fn canonical_form() {
        assert_eq!(addr("https://WWW.Example.com/path/?x=1#frag").canonical, "example.com/path?x=1");
        assert_eq!(addr("http://example.com/").canonical, "example.com");
        assert!(address_of("ftp://example.com").is_none());
    }
}

#[cfg(test)]
mod ported_tests {
    use super::*;

    fn matches(pattern: &str, href: &str) -> bool {
        pattern_matches(&normalize_pattern_rule(pattern).unwrap(), &address_of(href).unwrap())
    }

    #[test]
    fn regex_keeps_case() {
        assert_eq!(normalize_pattern_rule("/\\D+\\.com/i").unwrap(), "/\\D+\\.com/");
        assert_eq!(normalize_pattern_rule("/.*/").unwrap(), "/.*/");
        assert!(normalize_pattern_rule("/reddit(/").unwrap_err().contains("doesn't work"));
        assert!(normalize_pattern_rule("reddit.com").unwrap_err().contains("Use *"));
    }

    #[test]
    fn matching() {
        assert!(matches("*.reddit.com", "https://old.reddit.com/r/funny"));
        assert!(!matches("*.reddit.com", "https://notreddit.com/"));
        assert!(matches("*", "https://example.com/anything?x=1"));
        assert!(matches("*/r/*/comments/*", "https://reddit.com/r/pics/comments/1"));
        assert!(matches("/^http:\\/\\//", "http://example.com/"));
        assert!(!matches("/reddit\\.com\\/r\\/(funny|pics)/", "https://reddit.com/r/news"));
        assert!(pattern_matches_host("*.reddit.com", "www.old.reddit.com"));
    }
}
