/**
 * A list's rules, and the rules about them — the counterpart of ScreenControl's
 * `TargetSelection`.
 *
 * Every value is canonicalised on the way in, so the same site typed two ways
 * collapses to one entry, and the set is kept sorted. Canonicalising an already
 * canonical value returns it unchanged, so a value can pass through here twice.
 * Input that cannot be a rule throws with a message fit for the user; the
 * command validator calls `normalizeRuleValue` first so that never happens
 * mid-command.
 *
 * Pure: nothing here touches disk or the network.
 */

import { randomUUID } from "crypto";

import type { BlockRule, RuleEffect, RuleKind } from "../model/blocklist-model.js";
import { normalizePatternRule } from "../engine/pattern-match.js";
import { canonicalizeUrl } from "./address.js";

export { canonicalizeUrl, normalizePatternRule };

const MIN_TEXT_RULE_LENGTH = 2;

/**
 * Turns anything the user might paste (`https://www.Example.com/path?x=1`) into
 * the bare host we store and match against.
 */
export function normalizeDomain(input: string): string {
  let value = input.trim().toLowerCase();
  if (value.length === 0) throw new Error("Enter a website to block.");

  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  value = value.split("/")[0] ?? "";
  value = value.split("?")[0] ?? "";
  value = value.split("#")[0] ?? "";
  value = value.split("@").pop() ?? "";
  value = value.split(":")[0] ?? "";
  value = value.replace(/^www\./, "").replace(/\.$/, "");

  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value)) {
    throw new Error(`"${input.trim()}" does not look like a website address.`);
  }
  return value;
}

export function normalizeUrlRule(input: string): string {
  const raw = input.trim();
  if (raw.length === 0) throw new Error("Enter a full web address to block.");

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`"${raw}" is not a valid web address.`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http and https addresses can be blocked.");
  }
  if (!parsed.hostname.includes(".")) {
    throw new Error(`"${raw}" is not a valid web address.`);
  }
  return canonicalizeUrl(parsed);
}

export function normalizeAppRule(input: string): string {
  const value = input.trim().toLowerCase();
  if (value.length === 0) throw new Error("Choose an app to block.");
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(value) || !value.includes(".")) {
    throw new Error(`"${input.trim()}" is not a bundle identifier.`);
  }
  return value;
}

export function normalizeTextRule(input: string): string {
  const value = input.trim().toLowerCase();
  if (value.length < MIN_TEXT_RULE_LENGTH) {
    throw new Error(`Enter at least ${MIN_TEXT_RULE_LENGTH} characters to match.`);
  }
  return value;
}

export function normalizeRuleValue(kind: RuleKind, input: string): string {
  switch (kind) {
    case "domain":
      return normalizeDomain(input);
    case "url":
      return normalizeUrlRule(input);
    case "text":
      return normalizeTextRule(input);
    case "pattern":
      return normalizePatternRule(input);
    case "app":
      return normalizeAppRule(input);
  }
}

// -- the set ----------------------------------------------------------------

function sortRules(rules: BlockRule[]): BlockRule[] {
  return [...rules].sort((a, b) => a.kind.localeCompare(b.kind) || a.value.localeCompare(b.value));
}

function makeRule(
  id: string,
  kind: RuleKind,
  value: string,
  label: string | undefined,
  effect: RuleEffect,
): BlockRule {
  const trimmedLabel = label?.trim() ?? "";
  return {
    id,
    kind,
    value,
    ...(effect === "allow" ? { effect: "allow" as const } : {}),
    ...(trimmedLabel.length > 0 ? { label: trimmedLabel } : {}),
  };
}

/**
 * Adds a rule from raw input. Returns the same array when the value is already
 * there — whether it blocks or allows; a value is one rule, with one effect.
 */
export function addRule(
  rules: BlockRule[],
  kind: RuleKind,
  raw: string,
  label: string | undefined,
  makeId: () => string = randomUUID,
  effect: RuleEffect = "block",
): BlockRule[] {
  const value = normalizeRuleValue(kind, raw);
  if (rules.some((rule) => rule.kind === kind && rule.value === value)) return rules;
  return sortRules([...rules, makeRule(makeId(), kind, value, label, effect)]);
}

/**
 * Changes a rule in place, keeping its id. When the new value is already
 * another rule the two collapse into that one. `effect` left out keeps the
 * rule's own. Returns the same array when nothing changes.
 */
export function updateRule(
  rules: BlockRule[],
  ruleId: string,
  kind: RuleKind,
  raw: string,
  label: string | undefined,
  effect?: RuleEffect,
): BlockRule[] {
  const current = rules.find((rule) => rule.id === ruleId);
  if (!current) return rules;

  const value = normalizeRuleValue(kind, raw);
  const next = makeRule(current.id, kind, value, label, effect ?? current.effect ?? "block");
  if (JSON.stringify(next) === JSON.stringify(current)) return rules;

  const others = rules.filter((rule) => rule.id !== ruleId);
  if (others.some((rule) => rule.kind === kind && rule.value === value)) return others;
  return sortRules([...others, next]);
}

/** Removes a rule by id. Returns the same array when there is no such rule. */
export function removeRule(rules: BlockRule[], ruleId: string): BlockRule[] {
  return rules.some((rule) => rule.id === ruleId)
    ? rules.filter((rule) => rule.id !== ruleId)
    : rules;
}

/** The rule `value` would collide with, once canonical; null for new or invalid input. */
export function findRule(rules: BlockRule[], kind: RuleKind, raw: string): BlockRule | null {
  let value: string;
  try {
    value = normalizeRuleValue(kind, raw);
  } catch {
    return null;
  }
  return rules.find((rule) => rule.kind === kind && rule.value === value) ?? null;
}

/** Whether `value`, once canonical, is already in the set. False for input that can't be a rule. */
export function hasRule(rules: BlockRule[], kind: RuleKind, raw: string): boolean {
  return findRule(rules, kind, raw) !== null;
}
