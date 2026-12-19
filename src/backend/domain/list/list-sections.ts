/**
 * The rules for a list's plain fields — its name, way through, schedule,
 * instructions, and limits. ScreenControl keeps these on section drafts
 * (`LimitsDraft`, `ScheduleDraft`); here each is one function from a list to a
 * list, so `list-edit-reducer.ts` can stay a dispatcher with no rules of its own.
 * Rules and their canonical forms live next door in `rule-set.ts`.
 *
 * Pure: nothing here touches disk or the network.
 */

import { randomUUID } from "crypto";

import {
  EMPTY_LIMITS,
  MAX_CUSTOM_INSTRUCTIONS,
  sanitizeLimits,
  type BlockList,
  type InterventionMode,
  type ListLimits,
  type PassScope,
} from "../model/blocklist-model.js";
import type { Schedule } from "../schedule/schedule.js";

export function newList(
  name: string,
  mode: InterventionMode,
  makeId: () => string = randomUUID,
): BlockList {
  return {
    id: makeId(),
    name: name.trim(),
    enabled: true,
    rules: [],
    schedule: { mode: "always", windows: [] },
    interventionMode: mode,
    instructions: "",
    limits: { ...EMPTY_LIMITS },
  };
}

export function withName(list: BlockList, name: string): BlockList {
  return { ...list, name: name.trim() };
}

export function withMode(list: BlockList, mode: InterventionMode): BlockList {
  return { ...list, interventionMode: mode };
}

/**
 * Days are de-duplicated and sorted, and a window without an id gets one. The
 * validator has already refused days and times that make no sense.
 */
export function withSchedule(
  list: BlockList,
  schedule: Schedule,
  makeId: () => string = randomUUID,
): BlockList {
  const windows = schedule.windows.map((window) => ({
    id: window.id.length > 0 ? window.id : makeId(),
    days: [...new Set(window.days)].sort((a, b) => a - b),
    start: window.start,
    end: window.end,
  }));
  return { ...list, schedule: { mode: schedule.mode, windows } };
}

/** Long instructions cost tokens on every negotiation, so they are bounded. */
export function withInstructions(list: BlockList, instructions: string): BlockList {
  return { ...list, instructions: instructions.trim().slice(0, MAX_CUSTOM_INSTRUCTIONS) };
}

export function withPassScope(list: BlockList, scope: PassScope): BlockList {
  if ((list.passScope ?? "entry") === scope) return list;
  const { passScope: _, ...rest } = list;
  return scope === "list" ? { ...rest, passScope: "list" } : rest;
}

/** Clamped to the limit's range; `null` clears the override so the default applies. */
export function withLimit(list: BlockList, key: keyof ListLimits, value: number | null): BlockList {
  return { ...list, limits: sanitizeLimits({ ...list.limits, [key]: value }) };
}
