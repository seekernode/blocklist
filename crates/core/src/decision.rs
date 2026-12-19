//! The core blocking decision: given an address, an app, or a bare host, the
//! config, the passes, and the moment — is it blocked, and by which list?
//!
//! Every list goes through the same gates: master switch → unexpired pass →
//! list enabled and on schedule, with no live pass for the whole list → the
//! list's own verdict. A pass wins over
//! every rule; the first list whose verdict is "block" is the one whose way
//! through the block screen offers.
//!
//! A list's verdict comes from the most specific of its rules that match
//! (`specificity`): an exact page, then a pattern or text, then a domain (a
//! subdomain before its parent), then every website (`*`). On a tie, allow
//! beats block. An allow rule only ever speaks for its own list.
//!
//! A text rule that names a site path (`github.com/acme`) matches that site
//! (or a subdomain) at that path or below it, on a segment boundary, so it
//! does not also match `github.com/acme-fork`. Other text matches anywhere.

use url::Url;

use crate::model::{BlockList, BlockRule, BlocklistConfig, RuleKind};
use crate::passes::{has_active_grant, has_list_pass, Grant, GrantKind};
use crate::pattern::{address_of, clean_host, hostname, pattern_matches, pattern_matches_host, Address, EVERY_WEBSITE};
use crate::rules::{is_domain_shape, strip_scheme};
use crate::schedule::is_schedule_active;
use crate::time::{ms, Now};

#[derive(Debug, Clone, PartialEq)]
pub struct BlockMatch {
    pub list: BlockList,
    /// The block rule that decided it, for the block screen to name.
    pub rule: BlockRule,
}

pub fn is_list_active(list: &BlockList, now: &Now) -> bool {
    list.enabled && is_schedule_active(&list.schedule, now)
}

fn matches_domain(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

fn canonical_host(host: &str) -> String {
    let lower = host.to_lowercase();
    lower.strip_suffix('.').unwrap_or(&lower).to_string()
}

/// This Mac's own addresses are never blocked: the block screen is served from
/// 127.0.0.1, and a broad rule like `*` would otherwise block the block screen.
fn is_loopback(host: &str) -> bool {
    let ipv4_loopback = {
        let parts: Vec<&str> = host.split('.').collect();
        parts.len() == 4
            && parts[0] == "127"
            && parts[1..].iter().all(|p| (1..=3).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
    };
    host == "localhost"
        || host.ends_with(".localhost")
        || ipv4_loopback
        || host == "[::1]"
        || host == "::1"
        || host == "0.0.0.0"
}

/// How narrowly a rule picks out what it matches. Higher wins within a list.
pub fn specificity(rule: &BlockRule) -> i64 {
    match rule.kind {
        RuleKind::Url | RuleKind::App => 4000,
        RuleKind::Pattern if rule.value == EVERY_WEBSITE => 1000,
        RuleKind::Pattern | RuleKind::Text => 3000,
        // A subdomain is narrower than its parent: news.example.com beats example.com.
        RuleKind::Domain => 2000 + rule.value.split('.').count() as i64,
    }
}

fn deciding_rule<'a>(matching: impl Iterator<Item = &'a BlockRule>) -> Option<&'a BlockRule> {
    let mut best: Option<&BlockRule> = None;
    for rule in matching {
        best = match best {
            None => Some(rule),
            Some(current) => {
                let difference = specificity(rule) - specificity(current);
                if difference > 0 || (difference == 0 && rule.is_allow() && !current.is_allow()) {
                    Some(rule)
                } else {
                    Some(current)
                }
            }
        };
    }
    best
}

fn first_blocking_list(config: &BlocklistConfig, grants: &[Grant], now: &Now, matches: impl Fn(&BlockRule) -> bool) -> Option<BlockMatch> {
    let now_ms = ms(now);
    for list in config.lists.iter().filter(|l| is_list_active(l, now) && !has_list_pass(grants, &l.id, now_ms)) {
        if let Some(rule) = deciding_rule(list.rules.iter().filter(|r| matches(r))) {
            if !rule.is_allow() {
                return Some(BlockMatch { list: list.clone(), rule: rule.clone() });
            }
        }
    }
    None
}

/// Splits a text rule like `github.com/acme` into its site and path (with the
/// leading `/`). `None` when the text does not start with a site.
fn site_path(value: &str) -> Option<(&str, &str)> {
    let value = strip_scheme(value).unwrap_or(value);
    let value = value.strip_prefix("www.").unwrap_or(value);
    let (site, path) = value.split_at(value.find('/')?);
    is_domain_shape(site).then_some((site, path))
}

fn matches_site_path(address: &Address, site: &str, path: &str) -> bool {
    if !matches_domain(&address.host, site) {
        return false;
    }
    // The canonical address starts with its host; what follows is path and query.
    let rest = address.canonical[address.host.len()..].to_lowercase();
    let path = path.trim_end_matches('/');
    let Some(after) = rest.strip_prefix(path) else {
        return false;
    };
    // A path ending mid-word (`/acme`) must end a segment; one ending in a
    // separator (`/watch?v=`) is a plain prefix.
    after.is_empty() || after.starts_with(['/', '?', '&', '=']) || !path.ends_with(char::is_alphanumeric)
}

fn rule_matches_address(rule: &BlockRule, host: &str, address: &Address) -> bool {
    match rule.kind {
        RuleKind::Domain => matches_domain(host, &rule.value),
        RuleKind::Url => address.canonical == rule.value,
        RuleKind::Text => match site_path(&rule.value) {
            Some((site, path)) => matches_site_path(address, site, path),
            None => address.href.to_lowercase().contains(&rule.value),
        },
        RuleKind::Pattern => pattern_matches(&rule.value, address),
        RuleKind::App => false,
    }
}

/// Full-address matching. Every website rule kind can be judged here.
pub fn match_url(config: &BlocklistConfig, grants: &[Grant], href: &str, now: &Now) -> Option<BlockMatch> {
    if !config.enabled {
        return None;
    }
    let address = address_of(href)?;
    let host = canonical_host(&hostname(&Url::parse(href).ok()?));
    if is_loopback(&host) || has_active_grant(grants, GrantKind::Site, &host, ms(now)) {
        return None;
    }
    first_blocking_list(config, grants, now, |rule| rule_matches_address(rule, &host, &address))
}

/// Matches a macOS application by bundle id, whatever case macOS reports it in.
pub fn match_app(config: &BlocklistConfig, grants: &[Grant], bundle_id: &str, now: &Now) -> Option<BlockMatch> {
    if !config.enabled {
        return None;
    }
    let target = bundle_id.to_lowercase();
    if target.is_empty() || has_active_grant(grants, GrantKind::App, &target, ms(now)) {
        return None;
    }
    first_blocking_list(config, grants, now, |rule| rule.kind == RuleKind::App && rule.value == target)
}

/// Host-only matching, for an https CONNECT tunnel where the path is invisible.
///
/// A rule scoped to a path never blocks the whole host. An allow rule scoped
/// to a path on this host (an exact url, or a site-path text rule) lets the
/// host through, or the allowed pages could never load; the browser watcher
/// then judges each page by its full address. In a browser whose tabs cannot
/// be read (Firefox), the rest of that host is therefore not blocked. Other
/// text rules are matched against the host alone, and patterns count only when
/// they describe hosts (`*.reddit.com`, `*`).
pub fn match_host(config: &BlocklistConfig, grants: &[Grant], host: &str, now: &Now) -> bool {
    if !config.enabled {
        return false;
    }
    let target = canonical_host(host);
    if target.is_empty() || is_loopback(&target) || has_active_grant(grants, GrantKind::Site, &target, ms(now)) {
        return false;
    }
    first_blocking_list(config, grants, now, |rule| match rule.kind {
        RuleKind::Domain => matches_domain(&target, &rule.value),
        RuleKind::Text => match site_path(&rule.value) {
            Some((site, _)) => rule.is_allow() && matches_domain(&target, site),
            None => target.contains(&rule.value),
        },
        RuleKind::Url => {
            rule.is_allow() && rule.value.split(['/', '?']).next() == Some(clean_host(&target).as_str())
        }
        RuleKind::Pattern => pattern_matches_host(&rule.value, &target),
        RuleKind::App => false,
    })
    .is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures::*;
    use crate::model::RuleKind::*;
    use crate::passes::{new_grant, GrantSource, NewGrant};
    use crate::schedule::{Schedule, ScheduleMode, ScheduleWindow};
    use crate::time::local;

    fn now() -> Now {
        local(2026, 9, 23, 10, 0) // a Wednesday
    }

    fn list() -> BlockList {
        list_with(vec![
            rule(Domain, "youtube.com"),
            rule(Url, "news.ycombinator.com/item?id=1"),
            rule(Text, "shorts"),
            rule(App, "com.hnc.discord"),
        ])
    }

    fn pass(kind: GrantKind, target: &str, minutes: f64, at: i64) -> Grant {
        new_grant(
            &NewGrant {
                kind,
                target: target.into(),
                label: "".into(),
                source: GrantSource::Ai,
                reason: "".into(),
                verdict: "".into(),
                minutes,
                list_id: None,
                companion: None,
            },
            at,
        )
    }

    #[test]
    fn every_website_but_never_the_block_screen() {
        let everything = make_config(vec![list_with(vec![rule(Pattern, "*")])]);
        assert!(match_url(&everything, &[], "https://example.com/", &now()).is_some());
        assert!(match_url(&everything, &[], "http://127.0.0.1:8787/blocked?url=x", &now()).is_none());
        assert!(match_url(&everything, &[], "http://localhost:3000/", &now()).is_none());
        assert!(!match_host(&everything, &[], "localhost", &now()));
    }

    #[test]
    fn domain_and_subdomains() {
        let config = make_config(vec![list()]);
        assert!(match_url(&config, &[], "https://m.youtube.com/", &now()).is_some());
        assert!(match_url(&config, &[], "https://notyoutube.com/", &now()).is_none());
    }

    #[test]
    fn exact_address_across_schemes() {
        let config = make_config(vec![list()]);
        assert!(match_url(&config, &[], "http://news.ycombinator.com/item?id=1", &now()).is_some());
        assert!(match_url(&config, &[], "https://news.ycombinator.com/item?id=2", &now()).is_none());
    }

    #[test]
    fn text_anywhere() {
        assert!(match_url(&make_config(vec![list()]), &[], "https://example.com/shorts/abc", &now()).is_some());
    }

    #[test]
    fn master_switch_off() {
        let mut config = make_config(vec![list()]);
        config.enabled = false;
        assert!(match_url(&config, &[], "https://youtube.com", &now()).is_none());
    }

    #[test]
    fn list_outside_schedule() {
        let evenings = BlockList {
            schedule: Schedule {
                mode: ScheduleMode::During,
                windows: vec![ScheduleWindow { id: "w".into(), days: vec![3], start: "18:00".into(), end: "22:00".into() }],
            },
            ..list()
        };
        assert!(match_url(&make_config(vec![evenings]), &[], "https://youtube.com", &now()).is_none());
    }

    #[test]
    fn live_pass_wins() {
        let p = pass(GrantKind::Site, "youtube.com", 30.0, ms(&now()) - 60_000);
        assert!(match_url(&make_config(vec![list()]), &[p], "https://www.youtube.com/", &now()).is_none());
    }

    fn list_pass(list_id: &str, minutes: f64, at: i64) -> Grant {
        Grant { target: list_id.into(), ..pass(GrantKind::List, "", minutes, at) }
    }

    #[test]
    fn list_pass_lifts_only_its_own_list_until_it_ends() {
        let focus = BlockList { id: "focus".into(), ..list() };
        let other = BlockList { id: "other".into(), name: "Other".into(), ..list_with(vec![rule(Domain, "youtube.com")]) };
        let config = make_config(vec![focus, other]);
        let started = ms(&now()) - 60_000;
        let p = list_pass("focus", 30.0, started);
        assert!(match_app(&config, &[p.clone()], "com.hnc.discord", &now()).is_none());
        assert!(match_url(&config, &[p.clone()], "https://example.com/shorts/1", &now()).is_none());
        assert_eq!(match_url(&config, &[p.clone()], "https://youtube.com/", &now()).unwrap().list.name, "Other");
        assert!(match_host(&config, &[p.clone()], "youtube.com", &now()));
        let ended = list_pass("focus", 1.0, started - 120_000);
        assert!(match_app(&config, &[ended], "com.hnc.discord", &now()).is_some());
    }

    #[test]
    fn app_any_case() {
        assert!(match_app(&make_config(vec![list()]), &[], "com.hnc.Discord", &now()).is_some());
        let p = pass(GrantKind::App, "com.hnc.Discord", 5.0, ms(&now()));
        assert!(match_app(&make_config(vec![list()]), &[p], "com.hnc.Discord", &now()).is_none());
    }

    #[test]
    fn host_skips_exact_addresses() {
        let config = make_config(vec![list()]);
        assert!(!match_host(&config, &[], "news.ycombinator.com", &now()));
        assert!(match_host(&config, &[], "www.youtube.com", &now()));
    }

    fn deep_work() -> BlockList {
        BlockList {
            id: "deep".into(),
            name: "Deep Work".into(),
            ..list_with(vec![rule(Pattern, "*"), allow(Domain, "github.com"), rule(Url, "github.com/settings")])
        }
    }

    #[test]
    fn allow_carves_exception() {
        let config = make_config(vec![deep_work()]);
        assert!(match_url(&config, &[], "https://github.com/anthropics", &now()).is_none());
        assert!(match_url(&config, &[], "https://gist.github.com/x", &now()).is_none());
        assert_eq!(match_url(&config, &[], "https://news.ycombinator.com/", &now()).unwrap().rule.value, "*");
    }

    #[test]
    fn allow_loses_to_more_specific_block() {
        let m = match_url(&make_config(vec![deep_work()]), &[], "https://github.com/settings", &now()).unwrap();
        assert_eq!(m.rule.kind, Url);
    }

    #[test]
    fn subdomain_beats_parent() {
        let config = make_config(vec![list_with(vec![allow(Domain, "reddit.com"), rule(Domain, "old.reddit.com")])]);
        assert!(match_url(&config, &[], "https://old.reddit.com/", &now()).is_some());
        assert!(match_url(&config, &[], "https://www.reddit.com/", &now()).is_none());
    }

    #[test]
    fn allow_wins_a_tie() {
        let config = make_config(vec![list_with(vec![rule(Text, "shorts"), allow(Pattern, "youtube.com/shorts*")])]);
        assert!(match_url(&config, &[], "https://youtube.com/shorts/1", &now()).is_none());
    }

    #[test]
    fn allow_never_unblocks_another_list() {
        let other = BlockList { id: "attention".into(), name: "Attention".into(), ..list_with(vec![rule(Domain, "github.com")]) };
        let m = match_url(&make_config(vec![deep_work(), other]), &[], "https://github.com/", &now()).unwrap();
        assert_eq!(m.list.name, "Attention");
    }

    #[test]
    fn allow_only_while_list_on() {
        let off = BlockList { enabled: false, ..list_with(vec![allow(Domain, "youtube.com")]) };
        assert!(match_url(&make_config(vec![off, list()]), &[], "https://youtube.com/", &now()).is_some());
    }

    #[test]
    fn allow_counts_on_bare_host() {
        assert!(!match_host(&make_config(vec![deep_work()]), &[], "github.com", &now()));
        assert!(match_host(&make_config(vec![deep_work()]), &[], "example.com", &now()));
    }

    fn edge_and_node() -> BlockList {
        list_with(vec![rule(Pattern, "*"), allow(Text, "github.com/edgeandnode")])
    }

    #[test]
    fn path_exception_covers_everything_under_it() {
        let config = make_config(vec![edge_and_node()]);
        for href in [
            "https://github.com/edgeandnode",
            "https://github.com/edgeandnode/",
            "https://github.com/edgeandnode/graph-node/pull/1/files",
            "https://github.com/edgeandnode?tab=repositories",
            "https://www.github.com/EdgeAndNode/amp",
        ] {
            assert!(match_url(&config, &[], href, &now()).is_none(), "{href}");
        }
        for href in [
            "https://github.com/",
            "https://github.com/edgeandnode-fork",
            "https://github.com/edgeandnodex/repo",
            "https://github.com/other/edgeandnode",
            "https://notgithub.com/edgeandnode",
            "https://example.com/?next=github.com/edgeandnode",
        ] {
            assert!(match_url(&config, &[], href, &now()).is_some(), "{href}");
        }
    }

    #[test]
    fn site_path_ending_in_a_separator_is_a_prefix() {
        let config = make_config(vec![list_with(vec![rule(Text, "youtube.com/watch?v=")])]);
        assert!(match_url(&config, &[], "https://m.youtube.com/watch?v=abc", &now()).is_some());
        assert!(match_url(&config, &[], "https://youtube.com/watchlist", &now()).is_none());
    }

    #[test]
    fn path_allow_lets_its_host_through_the_tunnel() {
        let config = make_config(vec![edge_and_node()]);
        assert!(!match_host(&config, &[], "github.com", &now()));
        assert!(!match_host(&config, &[], "www.github.com", &now()));
        assert!(match_host(&config, &[], "notgithub.com", &now()));
        assert!(match_host(&config, &[], "example.com", &now()));

        let video = make_config(vec![list_with(vec![rule(Domain, "youtube.com"), allow(Url, "youtube.com/watch?v=abc")])]);
        assert!(!match_host(&video, &[], "www.youtube.com", &now()));
        assert!(match_host(&video, &[], "m.youtube.com", &now()));
    }

    #[test]
    fn path_block_never_blocks_its_whole_host() {
        let config = make_config(vec![list_with(vec![rule(Text, "youtube.com/shorts")])]);
        assert!(!match_host(&config, &[], "youtube.com", &now()));
        assert!(match_url(&config, &[], "https://youtube.com/shorts/1", &now()).is_some());
    }
}
