//! Resolving the names people use to the things Block List stores.
//!
//! Case-insensitive exact match first, then a unique prefix, then a unique
//! substring. Anything else — several candidates, or none — becomes a question
//! rather than a guess, which is what lets an agent say "Morning" and have it
//! land on "Morning Hook", but never on the wrong list.

pub enum Match<'a, T> {
    One(&'a T),
    Several(Vec<&'a T>),
    None,
}

pub fn match_by_label<'a, T>(query: &str, items: &'a [T], label: impl Fn(&T) -> String) -> Match<'a, T> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Match::None;
    }
    let exact: Vec<&T> = items.iter().filter(|i| label(i).to_lowercase() == q).collect();
    if exact.len() == 1 {
        return Match::One(exact[0]);
    }
    if exact.len() > 1 {
        return Match::Several(exact);
    }
    let prefix: Vec<&T> = items.iter().filter(|i| label(i).to_lowercase().starts_with(&q)).collect();
    if prefix.len() == 1 {
        return Match::One(prefix[0]);
    }
    let contains: Vec<&T> = items.iter().filter(|i| label(i).to_lowercase().contains(&q)).collect();
    if contains.len() == 1 {
        return Match::One(contains[0]);
    }
    let mut candidates: Vec<&T> = prefix.clone();
    for c in contains {
        if !candidates.iter().any(|p| std::ptr::eq(*p, c)) {
            candidates.push(c);
        }
    }
    if candidates.is_empty() { Match::None } else { Match::Several(candidates) }
}

/// Bundle-id shaped: reverse-DNS, no spaces. `com.hnc.Discord`, not `Discord`.
pub fn looks_like_bundle_id(value: &str) -> bool {
    let v = value.trim();
    let parts: Vec<&str> = v.split('.').collect();
    if parts.len() < 2 {
        return false;
    }
    let ok = |s: &str, first: bool| {
        !s.is_empty()
            && s.chars().enumerate().all(|(i, c)| {
                c.is_ascii_alphanumeric() || ((c == '_' || c == '-') && !(first && i == 0))
            })
    };
    ok(parts[0], true) && parts[1..].iter().all(|p| ok(p, false))
}
