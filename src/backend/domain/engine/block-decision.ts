/**
 * The core blocking decision: given an address, an app, or a bare host, the
 * config, the passes, and the moment — is it blocked, and by which list?
 *
 * ScreenControl's `BlockDecisionEngine`. Every list goes through the same
 * gates: master switch → unexpired pass → list enabled and on schedule → the
 * list's own verdict. A pass wins over every rule; the first list whose
 * verdict is "block" is the one whose way through the block screen offers.
 *
 * A list's verdict comes from the most specific of its rules that match
 * (`specificity`): an exact page, then a pattern or text, then a domain (a
 * subdomain before its parent), then every website (`*`). On a tie, allow
 * beats block. An allow rule only ever speaks for its own list, so allowing a
 * site in one list never unblocks it in another.
 *
 * Pure: it reads only its inputs, so every branch is a plain unit test.
 * `service/blocking/block-check.ts` feeds it the live config and passes.
 */

import type { BlockList, BlockRule, BlocklistConfig } from "../model/blocklist-model.js";
import {
  addressOf,
  EVERY_WEBSITE,
  patternMatches,
  patternMatchesHost,
  type Address,
} from "./pattern-match.js";
import { hasActiveGrant, hasListPass, type Grant } from "../passes/pass-ledger.js";
import { isScheduleActive } from "../schedule/schedule.js";

export interface BlockMatch {
  list: BlockList;
  /** The block rule that decided it, for the block screen to name. */
  rule: BlockRule;
}

export function isListActive(list: BlockList, now: Date): boolean {
  return list.enabled && isScheduleActive(list.schedule, now);
}

function activeLists(config: BlocklistConfig, now: Date): BlockList[] {
  return config.lists.filter((list) => isListActive(list, now));
}

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function canonicalHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, "");
}

/**
 * This Mac's own addresses are never blocked: the block screen is served from
 * 127.0.0.1, and a broad rule like `*` would otherwise block the block screen.
 */
function isLoopback(host: string): boolean {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127(\.\d{1,3}){3}$/.test(host) ||
    host === "[::1]" ||
    host === "::1" ||
    host === "0.0.0.0"
  );
}

/** How narrowly a rule picks out what it matches. Higher wins within a list. */
export function specificity(rule: BlockRule): number {
  switch (rule.kind) {
    case "url":
    case "app":
      return 4000;
    case "pattern":
      return rule.value === EVERY_WEBSITE ? 1000 : 3000;
    case "text":
      return 3000;
    case "domain":
      // A subdomain is narrower than its parent: news.example.com beats example.com.
      return 2000 + rule.value.split(".").length;
  }
}

const isAllow = (rule: BlockRule) => rule.effect === "allow";

/** The rule that decides a list's verdict among those that match, or null. */
function decidingRule(matching: BlockRule[]): BlockRule | null {
  let best: BlockRule | null = null;
  for (const rule of matching) {
    if (!best) {
      best = rule;
      continue;
    }
    const difference = specificity(rule) - specificity(best);
    if (difference > 0 || (difference === 0 && isAllow(rule) && !isAllow(best))) best = rule;
  }
  return best;
}

/** The first active list that blocks, judging each list only by its own rules. */
function firstBlockingList(
  config: BlocklistConfig,
  grants: Grant[],
  now: Date,
  matches: (rule: BlockRule) => boolean,
): BlockMatch | null {
  for (const list of activeLists(config, now)) {
    if (hasListPass(grants, list.id, now.getTime())) continue;
    const rule = decidingRule(list.rules.filter(matches));
    if (rule && !isAllow(rule)) return { list, rule };
  }
  return null;
}

function ruleMatchesAddress(rule: BlockRule, host: string, address: Address): boolean {
  switch (rule.kind) {
    case "domain":
      return matchesDomain(host, rule.value);
    case "url":
      return address.canonical === rule.value;
    case "text":
      return address.href.toLowerCase().includes(rule.value);
    case "pattern":
      return patternMatches(rule.value, address);
    case "app":
      return false;
  }
}

/** Full-address matching. Every website rule kind can be judged here. */
export function matchUrl(
  config: BlocklistConfig,
  grants: Grant[],
  href: string,
  now: Date,
): BlockMatch | null {
  if (!config.enabled) return null;

  const address = addressOf(href);
  if (!address) return null;

  const host = canonicalHost(new URL(href).hostname);
  if (isLoopback(host)) return null;
  if (hasActiveGrant(grants, "site", host, now.getTime())) return null;

  return firstBlockingList(config, grants, now, (rule) => ruleMatchesAddress(rule, host, address));
}

/** Matches a macOS application by bundle id, whatever case macOS reports it in. */
export function matchApp(
  config: BlocklistConfig,
  grants: Grant[],
  bundleId: string,
  now: Date,
): BlockMatch | null {
  if (!config.enabled) return null;

  const target = bundleId.toLowerCase();
  if (target.length === 0) return null;
  if (hasActiveGrant(grants, "app", target, now.getTime())) return null;

  return firstBlockingList(config, grants, now, (rule) => rule.kind === "app" && rule.value === target);
}

/**
 * Host-only matching, for an https CONNECT tunnel where the path is invisible.
 *
 * Exact-URL rules are deliberately skipped, allow and block alike: judging a
 * page by its host alone would over-block or over-allow the whole site. Text
 * rules are matched against the host alone, and patterns count only when they
 * describe hosts (`*.reddit.com`, `*`).
 */
export function matchHost(
  config: BlocklistConfig,
  grants: Grant[],
  host: string,
  now: Date,
): boolean {
  if (!config.enabled) return false;

  const target = canonicalHost(host);
  if (target.length === 0 || isLoopback(target)) return false;
  if (hasActiveGrant(grants, "site", target, now.getTime())) return false;

  const matches = (rule: BlockRule): boolean => {
    if (rule.kind === "domain") return matchesDomain(target, rule.value);
    if (rule.kind === "text") return target.includes(rule.value);
    if (rule.kind === "pattern") return patternMatchesHost(rule.value, target);
    return false;
  };
  return firstBlockingList(config, grants, now, matches) !== null;
}
