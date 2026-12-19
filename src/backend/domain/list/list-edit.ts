/**
 * One change to a list.
 *
 * The screens and the in-app agent both express list changes as these values
 * and fold them with `list-edit-reducer.ts`, so a list can only be changed one
 * way. Every variant maps onto one function in `list-sections.ts` or
 * `rule-set.ts`; the rule for the edit (trimming, clamping, canonicalising)
 * lives there, not here.
 *
 * An `addRule` for an app carries a bundle id. Resolving "Discord" to one is
 * input parsing, and happens in the command validator before an edit is built.
 *
 * Pure: nothing here touches disk or the network.
 */

import type {
  InterventionMode,
  ListLimits,
  PassScope,
  RuleEffect,
  RuleKind,
} from "../model/blocklist-model.js";
import type { Schedule } from "../schedule/schedule.js";

export type ListEdit =
  | { type: "setName"; name: string }
  | { type: "setMode"; mode: InterventionMode }
  | { type: "setSchedule"; schedule: Schedule }
  | { type: "setInstructions"; instructions: string }
  | { type: "setPassScope"; scope: PassScope }
  /** `null` clears the override, so the list follows the default again. */
  | { type: "setLimit"; key: keyof ListLimits; value: number | null }
  /** `effect` defaults to block. */
  | { type: "addRule"; kind: RuleKind; value: string; label?: string; effect?: RuleEffect }
  /** Replaces a rule's kind and value, keeping its id. `effect` left out keeps the rule's own. */
  | {
      type: "updateRule";
      ruleId: string;
      kind: RuleKind;
      value: string;
      label?: string;
      effect?: RuleEffect;
    }
  | { type: "removeRule"; ruleId: string };

export type ListEditType = ListEdit["type"];

export const LIMIT_KEYS: Array<keyof ListLimits> = [
  "maxMinutesPerPass",
  "dailyMinutes",
  "maxPassesPerDay",
  "reasonPassMinutes",
  "breatheSeconds",
  "minReasonLength",
];
