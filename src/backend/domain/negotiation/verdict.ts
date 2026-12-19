/**
 * What the negotiator answered, once it could be read — ScreenControl's
 * `Verdict` and `VerdictParser`.
 *
 * Hosted endpoints usually return the bare object; small or local models wrap
 * it in prose or code fences. So this takes the first `{ … }` span (inside a
 * fence if there is one) and reads the fields leniently: minutes are rounded
 * and clamped rather than refused. Null when a field is missing or the wrong
 * type — the gate turns that into the fallback pass.
 *
 * Pure: nothing here touches disk or the network.
 */

import { isRecord } from "../model/blocklist-model.js";

export interface Verdict {
  decision: "allow" | "deny";
  minutes: number;
  message: string;
  /** Entries the model chose to unlock. Checked against the list by the planner. */
  targets: string[];
  /** The model chose to unlock everything in the list. */
  wholeList: boolean;
}

/** The most a single verdict may propose: a day. */
export const MAX_VERDICT_MINUTES = 1440;
const MAX_MESSAGE_LENGTH = 280;

export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;

  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Reads a verdict from an already-parsed object. */
export function readVerdict(value: unknown): Verdict | null {
  if (!isRecord(value)) return null;

  const decision = typeof value.decision === "string" ? value.decision.toLowerCase() : "";
  if (decision !== "allow" && decision !== "deny") return null;

  const minutes = typeof value.minutes === "string" ? Number(value.minutes) : value.minutes;
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) return null;

  if (typeof value.message !== "string") return null;

  const targets = Array.isArray(value.targets)
    ? value.targets.filter((entry): entry is string => typeof entry === "string")
    : [];

  return {
    decision,
    minutes: Math.min(MAX_VERDICT_MINUTES, Math.max(0, Math.round(minutes))),
    message: value.message.trim().slice(0, MAX_MESSAGE_LENGTH),
    targets,
    wholeList: value.wholeList === true,
  };
}

/** Reads a verdict out of whatever text the model sent back. */
export function parseVerdict(raw: string): Verdict | null {
  return readVerdict(extractJson(raw));
}
