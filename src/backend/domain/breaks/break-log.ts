/**
 * What happened to each break, for the Breaks screen's "Today" and the agent.
 *
 * Pure: nothing here touches disk or the network.
 */

import { isRecord } from "../model/blocklist-model.js";
import type { BreakOutcome } from "./break-engine.js";
import type { BreakKind } from "./break-settings.js";

export interface BreakRecord {
  atMs: number;
  kind: BreakKind;
  outcome: Exclude<BreakOutcome, "cancelled">;
  /** "10 min" for a postpone, the reason for a held or negotiated one. */
  detail?: string;
}

export const BREAK_LOG_LIMIT = 500;

const OUTCOMES = ["taken", "skipped", "postponed", "natural", "emergency"] as const;

export function sanitizeBreakLog(value: unknown): BreakRecord[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((entry): BreakRecord[] => {
      if (!isRecord(entry)) return [];
      if (typeof entry.atMs !== "number") return [];
      if (entry.kind !== "eye" && entry.kind !== "long") return [];
      if (!OUTCOMES.includes(entry.outcome as (typeof OUTCOMES)[number])) return [];
      return [
        {
          atMs: entry.atMs,
          kind: entry.kind,
          outcome: entry.outcome as BreakRecord["outcome"],
          ...(typeof entry.detail === "string" ? { detail: entry.detail } : {}),
        },
      ];
    })
    .slice(-BREAK_LOG_LIMIT);
}

export interface BreakDay {
  taken: number;
  natural: number;
  skipped: number;
  postponed: number;
  emergency: number;
}

export function summarizeDay(records: BreakRecord[], sinceMs: number): BreakDay {
  const day: BreakDay = { taken: 0, natural: 0, skipped: 0, postponed: 0, emergency: 0 };
  for (const record of records) {
    if (record.atMs >= sinceMs) day[record.outcome] += 1;
  }
  return day;
}
