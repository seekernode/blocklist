/**
 * Time-boxed passes, as values.
 *
 * Every way through the block screen — a pause, a written reason, a negotiated
 * verdict — mints one of these. Nothing needs to wake up when a pass ends:
 * expiry is checked on every match. This module is ScreenControl's
 * `PassLedger`: the pass record, the canonical form of its target, and every
 * question asked of the ledger. `data/passes/pass-store.ts` keeps it on disk.
 *
 * Pure: nothing here touches disk or the network.
 */

import { randomUUID } from "crypto";

import { isRecord } from "../model/blocklist-model.js";

export type GrantSource = "pause" | "reason" | "ai";

/** `global` is a blanket pause; the others match a host or a bundle id. */
/** `list` lifts one list; its target is the list id. */
export type GrantKind = "site" | "app" | "global" | "list";

export interface Grant {
  id: string;
  kind: GrantKind;
  /** Hostname for sites, bundle id for apps, empty for a global pause. */
  target: string;
  /** Human-readable name, kept so history stays readable. */
  label: string;
  /** The list whose budget this pass drew on; empty for a global pause. */
  listId: string;
  /**
   * Unlocked alongside another pass by the same verdict. Runs concurrently, so
   * it counts as a pass for its own target but not again against the list's
   * daily minutes.
   */
  companion: boolean;
  source: GrantSource;
  reason: string;
  /** What the negotiator replied, when there was one. */
  verdict: string;
  minutes: number;
  startedAt: number;
  expiresAt: number;
}

export type NewGrant = Pick<
  Grant,
  "kind" | "target" | "label" | "source" | "reason" | "verdict" | "minutes"
> &
  Partial<Pick<Grant, "listId" | "companion">>;

/** How long ended passes are kept, for history and today's usage. */
export const HISTORY_MS = 30 * 24 * 60 * 60 * 1000;

const MINUTE_MS = 60_000;

/**
 * Targets are compared exactly, so they are stored in one canonical form.
 * Bundle ids are mixed case in the wild (`com.hnc.Discord`) while rules are
 * lowercased, which once meant an app pass never matched itself.
 */
export function normalizeTarget(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

/** Reads whatever is on disk, dropping anything unusable or older than the history window. */
export function sanitizeGrants(value: unknown, nowMs: number, makeId = randomUUID): Grant[] {
  if (!Array.isArray(value)) return [];
  const cutoff = nowMs - HISTORY_MS;

  return value.flatMap((entry): Grant[] => {
    if (!isRecord(entry)) return [];
    const startedAt = typeof entry.startedAt === "number" ? entry.startedAt : 0;
    if (startedAt < cutoff) return [];

    // Records written before apps existed stored a bare `host`.
    const legacyHost = typeof entry.host === "string" ? entry.host : null;
    const rawKind = entry.kind;
    const kind: GrantKind =
      rawKind === "site" || rawKind === "app" || rawKind === "global" || rawKind === "list"
        ? rawKind
        : legacyHost === "*"
          ? "global"
          : "site";

    const target =
      typeof entry.target === "string"
        ? entry.target
        : legacyHost !== null && legacyHost !== "*"
          ? legacyHost
          : "";

    const source = entry.source;
    return [
      {
        id: typeof entry.id === "string" && entry.id.length > 0 ? entry.id : makeId(),
        kind,
        target: storedTarget(kind, target),
        label: typeof entry.label === "string" && entry.label.length > 0 ? entry.label : target,
        listId: typeof entry.listId === "string" ? entry.listId : "",
        companion: entry.companion === true,
        source: source === "pause" || source === "reason" || source === "ai" ? source : "pause",
        reason: typeof entry.reason === "string" ? entry.reason : "",
        verdict: typeof entry.verdict === "string" ? entry.verdict : "",
        minutes: typeof entry.minutes === "number" ? entry.minutes : 0,
        startedAt,
        expiresAt: typeof entry.expiresAt === "number" ? entry.expiresAt : 0,
      },
    ];
  });
}

/** List ids are compared as written; hosts and bundle ids canonically. */
function storedTarget(kind: GrantKind, target: string): string {
  if (kind === "global") return "";
  if (kind === "list") return target;
  return normalizeTarget(target);
}

export function newGrant(input: NewGrant, nowMs: number, makeId = randomUUID): Grant {
  return {
    ...input,
    listId: input.listId ?? "",
    companion: input.companion ?? false,
    target: storedTarget(input.kind, input.target),
    id: makeId(),
    startedAt: nowMs,
    expiresAt: nowMs + input.minutes * MINUTE_MS,
  };
}

/** Appends a pass and drops anything past the history window. */
export function appendGrant(grants: Grant[], grant: Grant, nowMs: number): Grant[] {
  const cutoff = nowMs - HISTORY_MS;
  return [...grants.filter((entry) => entry.startedAt >= cutoff), grant];
}

/** Ends matching live passes now, keeping them in history. */
export function endGrants(
  grants: Grant[],
  nowMs: number,
  which: (grant: Grant) => boolean,
): Grant[] {
  return grants.map((grant) =>
    which(grant) && grant.expiresAt > nowMs ? { ...grant, expiresAt: nowMs } : grant,
  );
}

export function activeGrants(grants: Grant[], nowMs: number): Grant[] {
  return grants.filter((grant) => grant.expiresAt > nowMs);
}

function covers(grant: Grant, kind: GrantKind, target: string): boolean {
  if (grant.kind === "global") return true;
  if (grant.kind !== kind) return false;

  const stored = normalizeTarget(grant.target);
  if (kind === "site") return target === stored || target.endsWith(`.${stored}`);
  return target === stored;
}

/** A global pause covers everything; a site pass covers its subdomains too. */
export function hasActiveGrant(
  grants: Grant[],
  kind: GrantKind,
  target: string,
  nowMs: number,
): boolean {
  const needle = normalizeTarget(target);
  return grants.some((grant) => grant.expiresAt > nowMs && covers(grant, kind, needle));
}

/** A list pass lifts its own list only; another list blocking the same thing still blocks. */
export function hasListPass(grants: Grant[], listId: string, nowMs: number): boolean {
  return grants.some(
    (grant) => grant.kind === "list" && grant.expiresAt > nowMs && grant.target === listId,
  );
}

export function activeGlobalPause(grants: Grant[], nowMs: number): Grant | null {
  return grants.find((grant) => grant.kind === "global" && grant.expiresAt > nowMs) ?? null;
}

export function startOfDay(now: Date): number {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start.getTime();
}

export interface UsageToday {
  /** Passes granted for this target today. */
  passes: number;
  /** Minutes granted for this target today. */
  minutes: number;
  /** Minutes this list has handed out today, companions counted once. */
  listMinutes: number;
}

export function usageToday(
  grants: Grant[],
  kind: GrantKind,
  target: string,
  listId: string | null,
  now: Date,
): UsageToday {
  const since = startOfDay(now);
  const needle = normalizeTarget(target);

  let passes = 0;
  let minutes = 0;
  let listMinutes = 0;

  for (const grant of grants) {
    if (grant.startedAt < since) continue;
    if (listId !== null && grant.listId === listId && !grant.companion) {
      listMinutes += grant.minutes;
    }
    if (grant.kind !== "global" && covers(grant, kind, needle)) {
      passes += 1;
      minutes += grant.minutes;
    }
  }
  return { passes, minutes, listMinutes };
}

/** Newest first. */
export function grantHistory(grants: Grant[], limit: number): Grant[] {
  return [...grants].sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
}
