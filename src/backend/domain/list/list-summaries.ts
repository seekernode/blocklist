/**
 * How lists, rules, limits, and edits read in a sentence — for the action log,
 * the agent's view of the app, and the summary a command returns. The
 * counterpart of ScreenControl's `GroupSummaries`.
 *
 * Pure: nothing here touches disk or the network.
 */

import {
  NO_LIMIT,
  type BlockList,
  type InterventionMode,
  type ListLimits,
  type RuleEffect,
  type RuleKind,
} from "../model/blocklist-model.js";
import type { Schedule, ScheduleWindow } from "../schedule/schedule.js";
import type { ListEdit } from "./list-edit.js";

const LIMIT_WORDS: Record<keyof ListLimits, { label: string; unit: string; zeroIsNone: boolean }> =
  {
    maxMinutesPerPass: { label: "longest pass", unit: " min", zeroIsNone: true },
    dailyMinutes: { label: "minutes per day", unit: " min", zeroIsNone: true },
    maxPassesPerDay: { label: "passes per day", unit: "", zeroIsNone: true },
    reasonPassMinutes: { label: "reason pass", unit: " min", zeroIsNone: false },
    breatheSeconds: { label: "breathe delay", unit: " s", zeroIsNone: false },
    minReasonLength: { label: "shortest reason", unit: " characters", zeroIsNone: false },
  };

export const MODE_WORDS: Record<InterventionMode, string> = {
  block: "hard block",
  reason: "write a reason",
  negotiate: "negotiate",
  aiCheck: "AI check, then negotiate",
};

/** "no limit", "15 min", "default" — how a limit value reads in a summary. */
export function describeLimitValue(key: keyof ListLimits, value: number | null): string {
  if (value === null) return "default";
  const words = LIMIT_WORDS[key];
  if (words.zeroIsNone && value === NO_LIMIT) return "no limit";
  return `${value}${words.unit}`;
}

export function limitLabel(key: keyof ListLimits): string {
  return LIMIT_WORDS[key].label;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function describeWindow(window: ScheduleWindow): string {
  const days = window.days.map((day) => DAY_NAMES[day] ?? "?").join(",");
  return `${days} ${window.start}–${window.end}`;
}

export function describeSchedule(schedule: Schedule): string {
  if (schedule.mode === "always") return "always";
  const windows = schedule.windows.map(describeWindow).join("; ");
  return schedule.mode === "during" ? `during ${windows}` : `outside ${windows}`;
}

/** What a rule picks out: "youtube.com", "text “shorts”", "every website", "Discord". */
export function describeRuleTarget(rule: { kind: RuleKind; value: string; label?: string }): string {
  if (rule.kind === "text") return `text “${rule.value}”`;
  if (rule.kind === "pattern") {
    return rule.value === "*" ? "every website" : `pattern “${rule.value}”`;
  }
  if (rule.kind === "app") return rule.label ?? rule.value;
  return rule.value;
}

/** The target, marked when the rule allows rather than blocks. */
export function describeRule(rule: {
  kind: RuleKind;
  value: string;
  label?: string;
  effect?: RuleEffect;
}): string {
  const target = describeRuleTarget(rule);
  return rule.effect === "allow" ? `${target} (allowed)` : target;
}

/** "15 minutes", "5 hours", "1 h 30 min". */
export function describeMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest === 0) return `${hours} hour${hours === 1 ? "" : "s"}`;
  return `${hours} h ${rest} min`;
}

/** "a", "a and b", "a, b and c". */
export function joinWords(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** A short phrase for one edit, as it appears in an applied summary. */
export function describeListEdit(edit: ListEdit, before: BlockList): string {
  switch (edit.type) {
    case "setName":
      return `renamed to “${edit.name.trim()}”`;
    case "setMode":
      return `way through → ${MODE_WORDS[edit.mode]}`;
    case "setSchedule":
      return `schedule → ${describeSchedule(edit.schedule)}`;
    case "setInstructions":
      return edit.instructions.trim().length > 0 ? "updated instructions" : "cleared instructions";
    case "setPassScope":
      return edit.scope === "list"
        ? "a pass unlocks → the whole list"
        : "a pass unlocks → just what was asked for";
    case "setLimit":
      return `${limitLabel(edit.key)} → ${describeLimitValue(edit.key, edit.value)}`;
    case "addRule":
      return `added ${describeRule(edit)}`;
    case "updateRule": {
      const rule = before.rules.find((entry) => entry.id === edit.ruleId);
      return rule
        ? `changed ${describeRule(rule)} to ${describeRule(edit)}`
        : `changed a rule to ${describeRule(edit)}`;
    }
    case "removeRule": {
      const rule = before.rules.find((entry) => entry.id === edit.ruleId);
      return rule ? `removed ${describeRule(rule)}` : "removed a rule";
    }
  }
}
