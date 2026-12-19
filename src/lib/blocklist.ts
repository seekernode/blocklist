import * as React from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isRegexPattern } from "@main/domain/engine/pattern-match";

/**
 * - `domain` blocks a host and every subdomain of it.
 * - `url` blocks one exact address, path and query included.
 * - `text` blocks any address containing the text.
 * - `pattern` blocks addresses matching a wildcard or a regular expression.
 * - `app` blocks a macOS application by bundle id.
 */
export type RuleKind = "domain" | "url" | "text" | "pattern" | "app";

/** An allow rule is an exception to its own list's broader block rules. */
export type RuleEffect = "block" | "allow";

export const RULE_EFFECT_LABELS: Record<RuleEffect, string> = { block: "Block", allow: "Allow" };

export const RULE_EFFECT_HINTS: Record<RuleEffect, string> = {
  block: "Shows the block screen",
  allow: "Never blocked by this list, even when a broader rule matches",
};

export interface BlockRule {
  id: string;
  kind: RuleKind;
  /** Omitted for block. */
  effect?: "allow";
  value: string;
  /** Display name, for kinds whose value isn't readable. Apps use this. */
  label?: string;
}

export type ScheduleMode = "always" | "during" | "outside";

export interface ScheduleWindow {
  id: string;
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
  /** 24-hour `HH:MM`. */
  start: string;
  end: string;
}

export interface Schedule {
  mode: ScheduleMode;
  windows: ScheduleWindow[];
}

/** How a list behaves when you hit it. */
export type InterventionMode = "block" | "reason" | "negotiate" | "aiCheck";

export interface InterventionPolicy {
  maxMinutesPerPass: number;
  maxPassesPerSitePerDay: number;
  dailyTotalMinutes: number;
  reasonPassMinutes: number;
  breatheSeconds: number;
  minReasonLength: number;
  defaultMode: InterventionMode;
  houseRules: string;
  /** Appended to the negotiator's built-in instructions, never replacing them. */
  customInstructions: string;
  alwaysBlockedWindows: ScheduleWindow[];
  /** Minutes of warning before a scheduled list starts blocking; 0 is off. */
  headsUpMinutes: number;
}

export const MAX_CUSTOM_INSTRUCTIONS = 2000;

/** A limit of 0 means "no limit" everywhere in the policy. */
export const NO_LIMIT = 0;

export interface LimitField {
  key: keyof ListLimits;
  label: string;
  unit?: string;
  min: number;
  max: number;
  /** Whether 0 means "no limit" for this field. */
  zeroIsUnlimited: boolean;
}

/** One definition, shared by the list dialog, so labels and ranges cannot drift. */
export const LIMIT_FIELDS: LimitField[] = [
  {
    key: "maxMinutesPerPass",
    label: "Longest single pass",
    unit: "min",
    min: 0,
    max: 1440,
    zeroIsUnlimited: true,
  },
  {
    key: "dailyMinutes",
    label: "Minutes per day",
    unit: "min",
    min: 0,
    max: 1440,
    zeroIsUnlimited: true,
  },
  {
    key: "maxPassesPerDay",
    label: "Passes per site or app per day",
    min: 0,
    max: 50,
    zeroIsUnlimited: true,
  },
  {
    key: "reasonPassMinutes",
    label: "Pass earned by a written reason",
    unit: "min",
    min: 1,
    max: 240,
    zeroIsUnlimited: false,
  },
  {
    key: "breatheSeconds",
    label: "Pause before you can ask",
    unit: "s",
    min: 0,
    max: 300,
    zeroIsUnlimited: false,
  },
  {
    key: "minReasonLength",
    label: "Shortest reason accepted",
    unit: "ch",
    min: 0,
    max: 500,
    zeroIsUnlimited: false,
  },
];

/** The Settings value each list field falls back to. */
export function defaultLimits(policy: InterventionPolicy): Record<keyof ListLimits, number> {
  return {
    maxMinutesPerPass: policy.maxMinutesPerPass,
    maxPassesPerDay: policy.maxPassesPerSitePerDay,
    dailyMinutes: policy.dailyTotalMinutes,
    reasonPassMinutes: policy.reasonPassMinutes,
    breatheSeconds: policy.breatheSeconds,
    minReasonLength: policy.minReasonLength,
  };
}

export type GrantSource = "pause" | "reason" | "ai";
/** `list` lifts one list; its target is the list id and its label the list name. */
export type GrantKind = "site" | "app" | "global" | "list";

export interface Grant {
  id: string;
  kind: GrantKind;
  /** Hostname for sites, bundle id for apps, empty for a global pause. */
  target: string;
  label: string;
  /** The list whose budget this pass drew on; empty for a global pause. */
  listId: string;
  /** Unlocked alongside another pass, so its minutes are not counted again. */
  companion: boolean;
  source: GrantSource;
  reason: string;
  verdict: string;
  minutes: number;
  startedAt: number;
  expiresAt: number;
}

/** Per-list overrides of the Settings defaults; null inherits. */
export interface ListLimits {
  maxMinutesPerPass: number | null;
  maxPassesPerDay: number | null;
  dailyMinutes: number | null;
  reasonPassMinutes: number | null;
  breatheSeconds: number | null;
  minReasonLength: number | null;
}

export interface BlockList {
  id: string;
  name: string;
  enabled: boolean;
  rules: BlockRule[];
  schedule: Schedule;
  interventionMode: InterventionMode;
  /** Instructions for this list only, on top of the global ones. */
  instructions: string;
  limits: ListLimits;
  /** What one pass lets through; absent means `entry`. */
  passScope?: PassScope;
  /** Whether the schedule says this list is being enforced right now. */
  activeNow: boolean;
}

export interface BlockPageConfig {
  title: string;
  message: string;
}

export interface BlocklistState {
  enabled: boolean;
  systemProxyEnabled: boolean;
  lists: BlockList[];
  blockPage: BlockPageConfig;
  policy: InterventionPolicy;
  activeGrants: Grant[];
  proxyPort: number | null;
  proxyError: string | null;
  automationError: string | null;
}

export const BLOCKLIST_QUERY_KEY = ["blocklist"] as const;
export const HISTORY_QUERY_KEY = ["blocklist", "history"] as const;

export const RULE_KIND_LABELS: Record<RuleKind, string> = {
  domain: "Website",
  url: "Page",
  text: "Keyword",
  pattern: "Pattern",
  app: "App",
};

export const RULE_KIND_PLACEHOLDERS: Record<RuleKind, string> = {
  domain: "example.com",
  url: "youtube.com/feed/trending",
  text: "shorts",
  pattern: "*.reddit.com",
  app: "Choose from your installed apps",
};

export const RULE_KIND_HINTS: Record<RuleKind, string> = {
  domain: "Includes every subdomain",
  url: "This exact address only",
  text: "Any address containing this text",
  pattern: "Addresses matching a wildcard or regular expression",
  app: "Hidden when you open it",
};

/** The line under a rule's name in a list. */
export function ruleHint(rule: BlockRule): string {
  if (rule.kind !== "pattern") return RULE_KIND_HINTS[rule.kind];
  if (rule.value === "*") return "Every website";
  return isRegexPattern(rule.value) ? "Regular expression" : "Wildcard pattern";
}

export const INTERVENTION_LABELS: Record<InterventionMode, string> = {
  block: "Hard block",
  reason: "Write a reason",
  negotiate: "Negotiate",
  aiCheck: "AI check",
};

export const INTERVENTION_HINTS: Record<InterventionMode, string> = {
  block: "No way through. The block screen just says no.",
  reason: "Write down why, and get a short pass automatically.",
  negotiate: "Write down why, and let the AI decide inside your limits.",
  aiCheck: "A fast decision model (Jev) judges your reason in a second; unclear ones go to the negotiator.",
};

export type PassScope = "entry" | "list";

export const PASS_SCOPE_LABELS: Record<PassScope, string> = {
  entry: "Just what was asked for",
  list: "The whole list",
};

export const PASS_SCOPE_HINTS: Record<PassScope, string> = {
  entry: "A pass opens the app or site you hit. The negotiator can still open the whole list when you ask.",
  list: "A pass opens everything in this list until it runs out.",
};

export const GRANT_SOURCE_LABELS: Record<GrantSource, string> = {
  pause: "Pause",
  reason: "Reason",
  ai: "Negotiated",
};

export const DAY_INITIALS = ["S", "M", "T", "W", "T", "F", "S"];
export const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

function ipc() {
  return window.blocklist.ipc;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Something went wrong.";
}

function isBlocklistState(value: unknown): value is BlocklistState {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { lists?: unknown }).lists)
  );
}

/** Re-renders on an interval so countdowns tick without server round-trips. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = React.useState(() => Date.now());

  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);

  return now;
}

/**
 * Reads the block list state and keeps it live: the backend broadcasts after
 * every mutation, when a schedule opens or closes, and when a pass expires.
 */
export function useBlocklist() {
  const queryClient = useQueryClient();

  React.useEffect(() => {
    const apply = (value: unknown) => {
      if (isBlocklistState(value)) queryClient.setQueryData(BLOCKLIST_QUERY_KEY, value);
    };

    const offEvent = ipc().on("blocklist:updated", (_event, state) => apply(state));
    const offNotification = ipc().onNotification("blocklist:updated", (params) => {
      apply(Array.isArray(params) ? params[0] : params);
    });

    return () => {
      offEvent();
      offNotification();
    };
  }, [queryClient]);

  return useQuery({
    queryKey: BLOCKLIST_QUERY_KEY,
    queryFn: () => ipc().invoke<BlocklistState>("blocklist:getState"),
    staleTime: Infinity,
  });
}

export function useGrantHistory() {
  return useQuery({
    queryKey: HISTORY_QUERY_KEY,
    queryFn: () => ipc().invoke<Grant[]>("blocklist:getHistory"),
    refetchInterval: 15_000,
  });
}

export type ListStatus = "active" | "scheduled" | "off";

export const LIST_STATUS_LABELS: Record<ListStatus, string> = {
  active: "Active",
  scheduled: "Off schedule",
  off: "Off",
};

export function listStatus(list: BlockList): ListStatus {
  if (!list.enabled) return "off";
  return list.activeNow ? "active" : "scheduled";
}

/**
 * Only mentions the schedule and the intervention mode when they are not the
 * default, so an ordinary list reads as just "2 rules · Active".
 */
export function describeListDetails(list: BlockList): string {
  const details = [describeRuleCount(list.rules.length), LIST_STATUS_LABELS[listStatus(list)]];
  if (list.schedule.mode !== "always") details.push(describeSchedule(list.schedule));
  if (list.interventionMode !== "block") details.push(INTERVENTION_LABELS[list.interventionMode]);
  return details.join(" · ");
}

/** The daily minute budget in force for a list; 0 means no limit. */
export function dailyBudget(list: BlockList, policy: InterventionPolicy): number {
  return list.limits.dailyMinutes ?? policy.dailyTotalMinutes;
}

export function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** History with any live pass it hasn't caught up with yet, newest first. */
export function mergeGrants(history: Grant[], active: Grant[]): Grant[] {
  const byId = new Map(history.map((grant) => [grant.id, grant]));
  for (const grant of active) byId.set(grant.id, grant);
  return [...byId.values()].sort((a, b) => b.startedAt - a.startedAt);
}

/** The same sum the backend's gate enforces against the list's daily budget. */
export function listMinutesToday(grants: Grant[], listId: string, since: number): number {
  return grants
    .filter((grant) => grant.listId === listId && !grant.companion && grant.startedAt >= since)
    .reduce((sum, grant) => sum + grant.minutes, 0);
}

/**
 * What a typed rule most likely means: a bare word is a keyword, a host is a
 * website, and a host with a path is one page. Anything with a `*`, or written
 * between slashes like a regular expression, is a pattern. The backend
 * normalizes the value itself, so this only has to pick the kind.
 */
export function inferRuleKind(raw: string): Exclude<RuleKind, "app"> | null {
  if (isRegexPattern(raw) && raw.trim().length > 2) return "pattern";
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  if (value.length === 0) return null;
  if (/\s/.test(value)) return "text";
  if (value.includes("*")) return "pattern";

  const [, host = "", rest = ""] = /^([^/?#]*)(.*)$/.exec(value) ?? [];
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+\.?$/.test(host)) return "text";
  return rest.replace(/^\/+$/, "").length > 0 ? "url" : "domain";
}

/** `45 min`, `2 h`, `1 h 20 min`. */
export function formatDuration(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

export function formatClockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function describeRuleCount(count: number): string {
  if (count === 0) return "No rules";
  return count === 1 ? "1 rule" : `${count} rules`;
}

/** `m:ss` while under an hour, `h:mm:ss` beyond it. */
export function formatCountdown(msRemaining: number): string {
  const total = Math.max(0, Math.round(msRemaining / 1000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

function formatTime(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  if (hours === undefined || minutes === undefined) return time;
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function describeDays(days: number[]): string {
  if (days.length === 7) return "Every day";
  if (days.length === 5 && days.every((day) => day >= 1 && day <= 5)) return "Weekdays";
  if (days.length === 2 && days.includes(0) && days.includes(6)) return "Weekends";
  return days.map((day) => DAY_NAMES[day]?.slice(0, 3) ?? "").join(", ");
}

export function describeWindow(window: ScheduleWindow): string {
  const overnight = window.end <= window.start;
  return `${describeDays(window.days)} ${formatTime(window.start)} – ${formatTime(window.end)}${overnight ? " (next day)" : ""}`;
}

export function describeSchedule(schedule: Schedule): string {
  if (schedule.mode === "always") return "Always";
  if (schedule.windows.length === 0) return "No time windows set";

  const prefix = schedule.mode === "during" ? "Blocked" : "Blocked except";
  if (schedule.windows.length === 1) return `${prefix} ${describeWindow(schedule.windows[0])}`;
  return `${prefix} on ${schedule.windows.length} schedules`;
}
