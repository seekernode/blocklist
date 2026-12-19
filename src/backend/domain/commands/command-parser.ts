/**
 * Turns untyped JSON — from IPC, or from a model's tool call — into a typed
 * `Command`, or a plain-English reason it can't be one.
 *
 * Shape only. Whether a list exists, a name is ambiguous, or a time window
 * makes sense is the validator's call.
 *
 * Pure: nothing here touches disk or the network.
 */

import {
  INTERVENTION_MODES,
  isRecord,
  RULE_EFFECTS,
  RULE_KINDS,
  type RuleEffect,
  type InterventionMode,
  type ListLimits,
  type RuleKind,
} from "../model/blocklist-model.js";
import { LIMIT_KEYS, type ListEdit } from "../list/list-edit.js";
import type { Schedule, ScheduleWindow } from "../schedule/schedule.js";
import type { SettingEdit } from "../settings/setting-edit.js";
import type { BreakEdit } from "../breaks/break-edit.js";
import {
  BREAK_KINDS,
  DEFER_SIGNALS,
  SKIP_MODES,
  type BreakKind,
  type DeferSignal,
  type SkipMode,
} from "../breaks/break-settings.js";
import {
  COMMAND_TYPES,
  type Command,
  type ListRef,
  type RuleRef,
  type RuleSpec,
} from "./app-command.js";

export type ParseResult = { ok: true; command: Command } | { ok: false; error: string };

const MODES: InterventionMode[] = INTERVENTION_MODES;

class ParseError extends Error {}

function fail(message: string): never {
  throw new ParseError(message);
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim().length === 0) fail(`${what} is required.`);
  return value;
}

/** Text that may be empty — clearing instructions is a real change. */
function anyText(value: unknown, what: string): string {
  if (typeof value !== "string") fail(`${what} must be text.`);
  return value;
}

function flag(value: unknown, what: string): boolean {
  if (typeof value !== "boolean") fail(`${what} must be true or false.`);
  return value;
}

function finite(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(`${what} must be a number.`);
  return value;
}

function mode(value: unknown): InterventionMode {
  if (typeof value !== "string" || !MODES.includes(value as InterventionMode)) {
    fail(`A mode must be one of ${MODES.join(", ")}.`);
  }
  return value as InterventionMode;
}

function limitKey(value: unknown): keyof ListLimits {
  if (typeof value !== "string" || !(LIMIT_KEYS as string[]).includes(value)) {
    fail(`A limit key must be one of ${LIMIT_KEYS.join(", ")}.`);
  }
  return value as keyof ListLimits;
}

function ruleKind(value: unknown): RuleKind {
  if (typeof value !== "string" || !RULE_KINDS.includes(value as RuleKind)) {
    fail(`A rule's kind must be one of ${RULE_KINDS.join(", ")}.`);
  }
  return value as RuleKind;
}

function listRef(value: unknown): ListRef {
  // A bare string is the friendliest way to name a list, so accept it.
  if (typeof value === "string" && value.trim().length > 0) return { name: value };
  if (isRecord(value)) {
    if (typeof value.id === "string" && value.id.length > 0) return { id: value.id };
    if (typeof value.name === "string" && value.name.trim().length > 0) return { name: value.name };
  }
  return fail("Say which list: its id or its name.");
}

function ruleSpec(value: unknown): RuleSpec {
  if (!isRecord(value)) fail("Each rule needs a kind and a value.");
  const spec: RuleSpec = { kind: ruleKind(value.kind), value: text(value.value, "A rule's value") };
  if (typeof value.label === "string" && value.label.trim().length > 0) {
    spec.label = value.label.trim();
  }
  if (value.effect !== undefined) {
    if (typeof value.effect !== "string" || !RULE_EFFECTS.includes(value.effect as RuleEffect)) {
      fail(`A rule's effect must be one of ${RULE_EFFECTS.join(", ")}.`);
    }
    spec.effect = value.effect as RuleEffect;
  }
  return spec;
}

function ruleRef(value: unknown): RuleRef {
  if (typeof value === "string" && value.trim().length > 0) return { value };
  if (isRecord(value)) {
    if (typeof value.id === "string" && value.id.length > 0) return { id: value.id };
    if (typeof value.value === "string" && value.value.trim().length > 0) {
      return { value: value.value };
    }
  }
  return fail("Say which rule: its id or its value.");
}

function scheduleWindow(value: unknown): ScheduleWindow {
  if (!isRecord(value)) fail("A time window needs days, a start, and an end.");
  return {
    id: typeof value.id === "string" ? value.id : "",
    days: Array.isArray(value.days)
      ? value.days.filter((day): day is number => typeof day === "number")
      : [],
    start: typeof value.start === "string" ? value.start : "",
    end: typeof value.end === "string" ? value.end : "",
  };
}

function schedule(value: unknown): Schedule {
  if (!isRecord(value)) fail("A schedule needs a mode.");
  const scheduleMode = value.mode;
  if (scheduleMode !== "always" && scheduleMode !== "during" && scheduleMode !== "outside") {
    fail("A schedule's mode must be always, during, or outside.");
  }
  const windows = Array.isArray(value.windows) ? value.windows.map(scheduleWindow) : [];
  return { mode: scheduleMode, windows };
}

function listEdit(value: unknown): ListEdit {
  if (!isRecord(value)) fail("Each edit needs a type.");

  switch (value.type) {
    case "setName":
      return { type: "setName", name: text(value.name, "A list name") };
    case "setMode":
      return { type: "setMode", mode: mode(value.mode) };
    case "setSchedule":
      return { type: "setSchedule", schedule: schedule(value.schedule) };
    case "setInstructions":
      return { type: "setInstructions", instructions: anyText(value.instructions, "Instructions") };
    case "setPassScope":
      if (value.scope !== "entry" && value.scope !== "list") {
        fail("A pass scope must be entry or list.");
      }
      return { type: "setPassScope", scope: value.scope };
    case "setLimit":
      return {
        type: "setLimit",
        key: limitKey(value.key),
        value:
          value.value === null ? null : finite(value.value, "A limit (or null for the default)"),
      };
    case "addRule": {
      const spec = ruleSpec(value);
      return { type: "addRule", ...spec };
    }
    case "updateRule":
      return { type: "updateRule", ruleId: text(value.ruleId, "A rule id"), ...ruleSpec(value) };
    case "removeRule":
      return { type: "removeRule", ruleId: text(value.ruleId, "A rule id") };
    default:
      return fail(`Unknown edit "${String(value.type)}".`);
  }
}

function settingEdit(value: unknown): SettingEdit {
  if (!isRecord(value)) fail("A setting change needs a type.");

  switch (value.type) {
    case "setBlocking":
      return { type: "setBlocking", enabled: flag(value.enabled, "Blocking") };
    case "setSystemProxy":
      return { type: "setSystemProxy", enabled: flag(value.enabled, "The system proxy") };
    case "pauseAll":
      return {
        type: "pauseAll",
        minutes: finite(value.minutes, "A pause's minutes"),
        ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
      };
    case "resumeBlocking":
      return { type: "resumeBlocking" };
    case "setAlwaysBlockedWindows":
      if (!Array.isArray(value.windows)) fail("setAlwaysBlockedWindows needs a list of windows.");
      return { type: "setAlwaysBlockedWindows", windows: value.windows.map(scheduleWindow) };
    case "setDefaultMode":
      return { type: "setDefaultMode", mode: mode(value.mode) };
    case "setDefaultLimit":
      return {
        type: "setDefaultLimit",
        key: limitKey(value.key),
        value: finite(value.value, "A default limit"),
      };
    case "setHouseRules":
      return { type: "setHouseRules", text: anyText(value.text, "House rules") };
    case "setHeadsUpMinutes":
      return { type: "setHeadsUpMinutes", minutes: finite(value.minutes, "Heads-up minutes") };
    case "setExtraInstructions":
      return { type: "setExtraInstructions", text: anyText(value.text, "Instructions") };
    case "setBlockPage":
      return {
        type: "setBlockPage",
        ...(typeof value.title === "string" ? { title: value.title } : {}),
        ...(typeof value.message === "string" ? { message: value.message } : {}),
      };
    default:
      return fail(`Unknown setting "${String(value.type)}".`);
  }
}

function oneOfValues<T extends string>(value: unknown, values: readonly T[], what: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) {
    fail(`${what} must be one of ${values.join(", ")}.`);
  }
  return value as T;
}

function breakEdit(value: unknown): BreakEdit {
  if (!isRecord(value)) fail("A break change needs a type.");
  const kind = () => oneOfValues<BreakKind>(value.kind, BREAK_KINDS, "A break kind");

  switch (value.type) {
    case "setBreaksEnabled":
      return { type: "setBreaksEnabled", enabled: flag(value.enabled, "Breaks") };
    case "setBreakTiming":
      return {
        type: "setBreakTiming",
        kind: kind(),
        ...(value.enabled !== undefined ? { enabled: flag(value.enabled, "enabled") } : {}),
        ...(value.everyMinutes !== undefined
          ? { everyMinutes: finite(value.everyMinutes, "everyMinutes") }
          : {}),
        ...(value.durationSeconds !== undefined
          ? { durationSeconds: finite(value.durationSeconds, "durationSeconds") }
          : {}),
      };
    case "setBreakSchedule":
      return { type: "setBreakSchedule", schedule: schedule(value.schedule) };
    case "setDeferSignal":
      return {
        type: "setDeferSignal",
        signal: oneOfValues<DeferSignal>(value.signal, DEFER_SIGNALS, "A signal"),
        enabled: flag(value.enabled, "enabled"),
      };
    case "setDeferApps":
      if (!Array.isArray(value.apps)) fail("setDeferApps needs a list of apps.");
      return {
        type: "setDeferApps",
        apps: value.apps.map((app) => {
          if (!isRecord(app)) fail("Each app needs a bundleId and a name.");
          return {
            bundleId: text(app.bundleId, "A bundle id"),
            name: text(app.name, "An app name"),
          };
        }),
      };
    case "addDeferApp":
      return {
        type: "addDeferApp",
        app: text(value.app, "An app name or bundle id"),
        ...(typeof value.name === "string" && value.name.trim().length > 0
          ? { name: value.name.trim() }
          : {}),
      };
    case "removeDeferApp":
      return { type: "removeDeferApp", app: text(value.app, "An app name or bundle id") };
    case "postponeBreak":
      return { type: "postponeBreak", minutes: finite(value.minutes, "A postpone's minutes") };
    case "skipBreak":
      return { type: "skipBreak" };
    case "emergencyExit":
      return { type: "emergencyExit", phrase: anyText(value.phrase, "The sentence") };
    case "setEmergencyExit":
      return {
        type: "setEmergencyExit",
        ...(value.perDay !== undefined ? { perDay: finite(value.perDay, "perDay") } : {}),
        ...(value.pauseMinutes !== undefined
          ? { pauseMinutes: finite(value.pauseMinutes, "pauseMinutes") }
          : {}),
      };
    case "setSkipMode":
      return {
        type: "setSkipMode",
        mode: oneOfValues<SkipMode>(value.mode, SKIP_MODES, "A skip mode"),
      };
    case "setBreakInstructions":
      return {
        type: "setBreakInstructions",
        instructions: anyText(value.instructions, "Instructions"),
      };
    case "setHideFromScreenSharing":
      return { type: "setHideFromScreenSharing", enabled: flag(value.enabled, "enabled") };
    case "setSoftEye":
      return { type: "setSoftEye", enabled: flag(value.enabled, "enabled") };
    case "setBreakWarning":
      return { type: "setBreakWarning", kind: kind(), seconds: finite(value.seconds, "Warning seconds") };
    case "setAwayAfter":
      return { type: "setAwayAfter", seconds: finite(value.seconds, "Away-after seconds") };
    case "pauseBreaks":
      return { type: "pauseBreaks", minutes: finite(value.minutes, "A pause's minutes") };
    case "resumeBreaks":
      return { type: "resumeBreaks" };
    case "takeBreakNow":
      return { type: "takeBreakNow", kind: kind() };
    default:
      return fail(`Unknown break change "${String(value.type)}".`);
  }
}

function listOf<T>(value: unknown, parse: (entry: unknown) => T, what: string): T[] {
  if (!Array.isArray(value) || value.length === 0) fail(`${what} needs at least one entry.`);
  return value.map(parse);
}

function parse(raw: unknown): Command {
  if (!isRecord(raw)) fail("A command must be an object with a type.");

  switch (raw.type) {
    case "createList":
      return {
        type: "createList",
        name: text(raw.name, "A list name"),
        ...(raw.edits !== undefined ? { edits: listOf(raw.edits, listEdit, "edits") } : {}),
        ...(raw.rules !== undefined ? { rules: listOf(raw.rules, ruleSpec, "rules") } : {}),
      };
    case "editList":
      return {
        type: "editList",
        list: listRef(raw.list),
        edits: Array.isArray(raw.edits) ? raw.edits.map(listEdit) : fail("editList needs edits."),
      };
    case "addRules":
      return {
        type: "addRules",
        list: listRef(raw.list),
        rules: listOf(raw.rules, ruleSpec, "addRules"),
      };
    case "removeRules":
      return {
        type: "removeRules",
        list: listRef(raw.list),
        rules: listOf(raw.rules, ruleRef, "removeRules"),
      };
    case "deleteList":
      return { type: "deleteList", list: listRef(raw.list) };
    case "setListEnabled":
      return {
        type: "setListEnabled",
        list: listRef(raw.list),
        enabled: flag(raw.enabled, "enabled"),
      };
    case "changeSetting":
      return { type: "changeSetting", edit: settingEdit(raw.edit) };
    case "changeBreaks":
      return { type: "changeBreaks", edit: breakEdit(raw.edit) };
    case "relock":
      return { type: "relock", passId: text(raw.passId, "A pass id") };
    default:
      return fail(
        `Unknown command "${String(raw.type)}". Known commands: ${COMMAND_TYPES.join(", ")}.`,
      );
  }
}

export function parseCommand(raw: unknown): ParseResult {
  try {
    return { ok: true, command: parse(raw) };
  } catch (error) {
    if (error instanceof ParseError) return { ok: false, error: error.message };
    throw error;
  }
}
