/**
 * Pattern rules: a wildcard like `*.reddit.com` or `reddit.com/r/*`, or a
 * regular expression between slashes like `/reddit\.com\/r\/(funny|pics)/`.
 *
 * - A wildcard without a `/` is matched against the host alone (without
 *   `www.`), so `*.reddit.com` is any subdomain and `reddit.*` any ending.
 * - A wildcard with a `/` is matched against the whole canonical address —
 *   host, path, query — so `youtube.com/shorts*` is every Short.
 *   Either way it must match all of it; `*` stands for anything, even nothing,
 *   so `*` alone is every website — a deliberate "Deep Work" list.
 *   Loopback addresses are never blocked (see `block-decision.ts`), so the
 *   block screen itself stays reachable.
 * - A regular expression is searched for, case-insensitively, in the address
 *   as the browser shows it and in its canonical form, so it can be anchored
 *   with `^https://` or written against `reddit.com/r/…` alike.
 *
 * Pure and free of Node imports, so the rule editor tests a pattern with the
 * same code that enforces it.
 */

import { canonicalizeUrl } from "../list/address.js";

export const MAX_PATTERN_LENGTH = 300;

/** The pattern that blocks every website. */
export const EVERY_WEBSITE = "*";
const REGEX_FORM = /^\/([\s\S]+)\/([a-z]*)$/;

export interface Address {
  /** Lowercase, without `www.` or a trailing dot. */
  host: string;
  /** `canonicalizeUrl` of the address. */
  canonical: string;
  /** As the browser reported it. */
  href: string;
}

export function isRegexPattern(value: string): boolean {
  return REGEX_FORM.test(value.trim());
}

/** Throws with a message fit for the user when the input can't be a pattern. */
export function normalizePatternRule(input: string): string {
  const raw = input.trim();
  if (raw.length === 0) throw new Error("Enter a pattern to match.");
  if (raw.length > MAX_PATTERN_LENGTH) {
    throw new Error(`Keep a pattern under ${MAX_PATTERN_LENGTH} characters.`);
  }

  const regex = REGEX_FORM.exec(raw);
  if (regex) {
    const body = regex[1] ?? "";
    try {
      new RegExp(body, "i");
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`That regular expression doesn't work: ${reason}`);
    }
    return `/${body}/`;
  }

  const value = raw
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/^www\./, "");
  if (/\s/.test(value)) {
    throw new Error("A pattern can't contain spaces. Use * for anything in between.");
  }
  if (!value.includes("*")) {
    throw new Error(
      "Use * for the part that varies, like *.reddit.com, or write a regular expression between slashes.",
    );
  }
  // `*.*`, `**` and the like all mean every website; store them one way.
  return /^[*.]+$/.test(value) ? EVERY_WEBSITE : value;
}

// -- matching ---------------------------------------------------------------

// The watcher checks every rule once a second; compile each pattern once.
const compiled = new Map<string, RegExp | null>();

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function build(value: string): RegExp | null {
  try {
    const regex = REGEX_FORM.exec(value);
    if (regex) return new RegExp(regex[1] ?? "", "i");
    return new RegExp(`^${value.split("*").map(escapeRegExp).join(".*")}$`, "i");
  } catch {
    return null;
  }
}

function compile(value: string): RegExp | null {
  const cached = compiled.get(value);
  if (cached !== undefined) return cached;
  const regex = build(value);
  if (compiled.size >= 500) compiled.clear();
  compiled.set(value, regex);
  return regex;
}

/** Parses an address the way the matcher sees it; null for anything but http(s). */
export function addressOf(href: string): Address | null {
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return {
    host: parsed.hostname
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/\.$/, ""),
    canonical: canonicalizeUrl(parsed),
    href,
  };
}

export function patternMatches(value: string, address: Address): boolean {
  const regex = compile(value);
  if (!regex) return false;
  if (REGEX_FORM.test(value)) return regex.test(address.href) || regex.test(address.canonical);
  return regex.test(value.includes("/") ? address.canonical : address.host);
}

/**
 * For an https tunnel, where only the host is known. Path wildcards and
 * regular expressions are skipped: judging them on the host alone could block
 * a whole site for one of its pages.
 */
export function patternMatchesHost(value: string, host: string): boolean {
  if (REGEX_FORM.test(value) || value.includes("/")) return false;
  return compile(value)?.test(host.replace(/^www\./, "")) ?? false;
}
