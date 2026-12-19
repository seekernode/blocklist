/**
 * Turns a command into something the executor can apply without judgement
 * calls — ScreenControl's `CommandValidator`.
 *
 * Input parsing only: resolving list, rule, and app names to ids, and refusing
 * input that a rule function would throw on or that could never work (a
 * schedule with no windows, a clashing list name). Every rule about what a list
 * *is* stays in `domain/list/`, which runs the same way for the screens.
 *
 * Pure: nothing here touches disk or the network.
 */

import type { BlockList } from "../model/blocklist-model.js";
import type { ListEdit } from "../list/list-edit.js";
import { describeRule, joinWords } from "../list/list-summaries.js";
import { findRule, normalizeAppRule, normalizeRuleValue } from "../list/rule-set.js";
import type { Grant } from "../passes/pass-ledger.js";
import { parseTimeOfDay, type Schedule, type ScheduleWindow } from "../schedule/schedule.js";
import { MAX_PAUSE_MINUTES, type SettingEdit } from "../settings/setting-edit.js";
import type { InstalledAppRef } from "../apps/installed-app.js";
import { checkBreakEdit, type BreakEdit } from "../breaks/break-edit.js";
import type { Command, ListRef, RuleRef, RuleSpec } from "./app-command.js";
import { looksLikeBundleId, matchByLabel } from "./label-match.js";

export interface ValidationContext {
  lists: BlockList[];
  /** Installed apps, or null when the command has no app names to resolve. */
  installedApps: InstalledAppRef[] | null;
  /** Live passes, so a relock can only name one that exists. */
  activePasses: Grant[];
}

export type Validation =
  | {
      status: "resolved";
      /** The list it targets; null for a create, which mints its own, and for settings. */
      listId: string | null;
      /** Edits with every name resolved; what the executor folds onto the list. */
      edits: ListEdit[];
      /** Anything worth adding to the summary, like rules that were already there. */
      note: string;
      /** A break change with every app name resolved, when it named one. */
      breakEdit?: BreakEdit;
    }
  | { status: "needsClarification"; question: string; candidates: string[] }
  | { status: "rejected"; reason: string };

type Failure = Exclude<Validation, { status: "resolved" }>;
type Step<T> = { ok: true; value: T } | { ok: false; failure: Failure };

const ok = <T>(value: T): Step<T> => ({ ok: true, value });
const reject = <T>(reason: string): Step<T> => ({
  ok: false,
  failure: { status: "rejected", reason },
});
const ask = <T>(question: string, candidates: string[]): Step<T> => ({
  ok: false,
  failure: { status: "needsClarification", question, candidates },
});

function resolved(listId: string | null, edits: ListEdit[] = [], note = ""): Validation {
  return { status: "resolved", listId, edits, note };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// -- lists ------------------------------------------------------------------

export function resolveList(ref: ListRef, lists: BlockList[]): Step<BlockList> {
  if ("id" in ref) {
    const found = lists.find((list) => list.id === ref.id);
    return found ? ok(found) : reject(`There is no list with id ${ref.id}.`);
  }

  const match = matchByLabel(ref.name, lists, (list) => list.name);
  if (match.kind === "one") return ok(match.value);
  if (match.kind === "several") {
    return ask(
      `Which list did you mean by “${ref.name}”?`,
      match.values.map((list) => list.name),
    );
  }
  return ask(
    `There is no list called “${ref.name}”.`,
    lists.map((list) => list.name),
  );
}

/** List names must stay unique, or resolving one by name would become a guess. */
function checkName(name: string, lists: BlockList[], selfId: string | null): Step<string> {
  const trimmed = name.trim();
  if (trimmed.length === 0) return reject("A list needs a name.");
  const clash = lists.find(
    (list) => list.id !== selfId && list.name.toLowerCase() === trimmed.toLowerCase(),
  );
  if (clash) return reject(`There is already a list called “${clash.name}”.`);
  return ok(trimmed);
}

function checkWindows(windows: ScheduleWindow[]): Step<ScheduleWindow[]> {
  for (const window of windows) {
    if (
      window.days.length === 0 ||
      window.days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
    ) {
      return reject("A time window needs at least one day, from 0 (Sunday) to 6 (Saturday).");
    }
    for (const time of [window.start, window.end]) {
      if (parseTimeOfDay(time) === null) {
        return reject(`“${time}” is not a time of day. Use HH:MM, like 09:00.`);
      }
    }
  }
  return ok(windows);
}

function checkSchedule(schedule: Schedule): Step<Schedule> {
  const windows = checkWindows(schedule.windows);
  if (!windows.ok) return windows;
  if (schedule.mode !== "always" && schedule.windows.length === 0) {
    return reject("A schedule other than “always” needs at least one time window.");
  }
  return ok(schedule);
}

// -- rules ------------------------------------------------------------------

function resolveApp(
  spec: RuleSpec,
  installed: InstalledAppRef[] | null,
): Step<{ value: string; label: string }> {
  const raw = spec.value.trim();

  // The screen's app picker supplies both, and an explicit pair is taken at its word.
  if (looksLikeBundleId(raw) && spec.label !== undefined) {
    return ok({ value: normalizeAppRule(raw), label: spec.label });
  }

  const apps = installed ?? [];
  if (looksLikeBundleId(raw)) {
    const found = apps.find((app) => app.bundleId.toLowerCase() === raw.toLowerCase());
    if (found) return ok({ value: normalizeAppRule(found.bundleId), label: found.name });
    // If the app list couldn't be read at all, don't block the user on it.
    if (apps.length === 0) return ok({ value: normalizeAppRule(raw), label: raw });
    return reject(`No installed app has the bundle id “${raw}”.`);
  }

  const match = matchByLabel(raw, apps, (app) => app.name);
  if (match.kind === "one") {
    return ok({ value: normalizeAppRule(match.value.bundleId), label: match.value.name });
  }
  if (match.kind === "several") {
    return ask(
      `Which app did you mean by “${raw}”?`,
      match.values.map((app) => app.name),
    );
  }
  return ask(`No installed app is called “${raw}”.`, []);
}

type AddRule = Extract<ListEdit, { type: "addRule" }>;
type UpdateRule = Extract<ListEdit, { type: "updateRule" }>;

/** Resolves an app name, or refuses input that can't be a rule of its kind. */
function resolveRule(spec: RuleSpec, installed: InstalledAppRef[] | null): Step<AddRule> {
  const effect = spec.effect !== undefined ? { effect: spec.effect } : {};
  try {
    if (spec.kind === "app") {
      // Nothing on a list blocks every app, so an allowed app would change nothing.
      if (spec.effect === "allow") {
        return reject(
          "Apps can only be blocked. No rule blocks every app, so allowing one would change nothing.",
        );
      }
      const app = resolveApp(spec, installed);
      if (!app.ok) return app;
      return ok({ type: "addRule", kind: "app", value: app.value.value, label: app.value.label });
    }
    return ok({
      type: "addRule",
      kind: spec.kind,
      value: normalizeRuleValue(spec.kind, spec.value),
      ...(spec.label !== undefined ? { label: spec.label } : {}),
      ...effect,
    });
  } catch (error) {
    return reject(errorText(error));
  }
}

function resolveRules(specs: RuleSpec[], installed: InstalledAppRef[] | null): Step<AddRule[]> {
  const out: AddRule[] = [];
  for (const spec of specs) {
    const rule = resolveRule(spec, installed);
    if (!rule.ok) return rule;
    out.push(rule.value);
  }
  return ok(out);
}

function resolveRuleRefs(refs: RuleRef[], list: BlockList): Step<string[]> {
  const ids: string[] = [];
  for (const ref of refs) {
    if ("id" in ref) {
      if (!list.rules.some((rule) => rule.id === ref.id)) {
        return reject(`“${list.name}” has no rule with id ${ref.id}.`);
      }
      ids.push(ref.id);
      continue;
    }

    const query = ref.value.trim().toLowerCase();
    const exactValue = list.rules.filter((rule) => rule.value === query);
    const match =
      exactValue.length === 1
        ? ({ kind: "one", value: exactValue[0] } as const)
        : matchByLabel(ref.value, list.rules, (rule) => rule.label ?? rule.value);

    if (match.kind === "one") {
      ids.push(match.value.id);
    } else if (match.kind === "several") {
      return ask(`Which rule did you mean by “${ref.value}”?`, match.values.map(describeRule));
    } else {
      return ask(`“${ref.value}” isn't in “${list.name}”.`, list.rules.map(describeRule));
    }
  }
  return ok([...new Set(ids)]);
}

/** Checks and resolves caller-supplied edits. `list` is null for a list not yet created. */
function checkEdits(
  edits: ListEdit[],
  list: BlockList | null,
  lists: BlockList[],
  installed: InstalledAppRef[] | null,
): Step<ListEdit[]> {
  const out: ListEdit[] = [];
  for (const edit of edits) {
    switch (edit.type) {
      case "setName": {
        const name = checkName(edit.name, lists, list?.id ?? null);
        if (!name.ok) return name;
        out.push({ type: "setName", name: name.value });
        break;
      }
      case "setSchedule": {
        const schedule = checkSchedule(edit.schedule);
        if (!schedule.ok) return schedule;
        out.push(edit);
        break;
      }
      case "addRule": {
        const rule = resolveRule(edit, installed);
        if (!rule.ok) return rule;
        out.push(rule.value);
        break;
      }
      case "updateRule": {
        const current = list?.rules.find((rule) => rule.id === edit.ruleId);
        if (!list || !current) return reject(`There is no rule with id ${edit.ruleId} to change.`);
        const rule = resolveRule(edit, installed);
        if (!rule.ok) return rule;
        const { kind, value, label, effect } = rule.value;
        const clash = list.rules.find(
          (entry) => entry.id !== current.id && entry.kind === kind && entry.value === value,
        );
        if (clash) return reject(`${describeRule(clash)} is already in “${list.name}”.`);
        out.push({
          type: "updateRule",
          ruleId: current.id,
          kind,
          value,
          ...(label !== undefined ? { label } : {}),
          ...(effect !== undefined ? { effect } : {}),
        });
        break;
      }
      case "removeRule":
        if (!list || !list.rules.some((rule) => rule.id === edit.ruleId)) {
          return reject(`There is no rule with id ${edit.ruleId} to remove.`);
        }
        out.push(edit);
        break;
      default:
        out.push(edit);
    }
  }
  return ok(out);
}

// -- settings ---------------------------------------------------------------

function checkSetting(edit: SettingEdit): Step<SettingEdit> {
  switch (edit.type) {
    case "pauseAll": {
      const minutes = Math.round(edit.minutes);
      if (minutes < 1 || minutes > MAX_PAUSE_MINUTES) {
        return reject(`Pause for between 1 and ${MAX_PAUSE_MINUTES} minutes.`);
      }
      return ok(edit);
    }
    case "setAlwaysBlockedWindows": {
      const windows = checkWindows(edit.windows);
      return windows.ok ? ok(edit) : windows;
    }
    default:
      return ok(edit);
  }
}

// -- commands ---------------------------------------------------------------

function ruleSpecsIn(command: Command): RuleSpec[] {
  const edits =
    command.type === "createList"
      ? (command.edits ?? [])
      : command.type === "editList"
        ? command.edits
        : [];
  const fromEdits = edits.filter(
    (edit): edit is AddRule | UpdateRule => edit.type === "addRule" || edit.type === "updateRule",
  );
  const fromRules =
    command.type === "createList"
      ? (command.rules ?? [])
      : command.type === "addRules"
        ? command.rules
        : [];
  return [...fromEdits, ...fromRules];
}

/** Whether validating this command needs the installed-app list loaded first. */
export function needsInstalledApps(command: Command): boolean {
  if (command.type === "changeBreaks") {
    const edit = command.edit;
    return edit.type === "addDeferApp" && !(looksLikeBundleId(edit.app) && edit.name !== undefined);
  }
  return ruleSpecsIn(command).some(
    (spec) => spec.kind === "app" && !(looksLikeBundleId(spec.value) && spec.label !== undefined),
  );
}

export function validateCommand(command: Command, context: ValidationContext): Validation {
  const { lists, installedApps } = context;

  switch (command.type) {
    case "createList": {
      const name = checkName(command.name, lists, null);
      if (!name.ok) return name.failure;
      const edits = checkEdits(command.edits ?? [], null, lists, installedApps);
      if (!edits.ok) return edits.failure;
      const rules = resolveRules(command.rules ?? [], installedApps);
      if (!rules.ok) return rules.failure;
      return resolved(null, [
        { type: "setName", name: name.value },
        ...edits.value,
        ...rules.value,
      ]);
    }

    case "editList": {
      const list = resolveList(command.list, lists);
      if (!list.ok) return list.failure;
      const edits = checkEdits(command.edits, list.value, lists, installedApps);
      if (!edits.ok) return edits.failure;
      return resolved(list.value.id, edits.value);
    }

    case "addRules": {
      const list = resolveList(command.list, lists);
      if (!list.ok) return list.failure;
      const rules = resolveRules(command.rules, installedApps);
      if (!rules.ok) return rules.failure;

      const existing = (rule: AddRule) => findRule(list.value.rules, rule.kind, rule.value);
      const fresh = rules.value.filter((rule) => existing(rule) === null);
      // Described as they are on the list, so "already there" says whether it blocks or allows.
      const skipped = rules.value.flatMap((rule) => existing(rule) ?? []);
      if (fresh.length === 0) {
        return {
          status: "rejected",
          reason:
            skipped.length === 1
              ? `${describeRule(skipped[0])} is already in “${list.value.name}”. Edit that rule to change it.`
              : `All of those are already in “${list.value.name}”.`,
        };
      }
      const note =
        skipped.length > 0 ? ` (already there: ${joinWords(skipped.map(describeRule))})` : "";
      return resolved(list.value.id, fresh, note);
    }

    case "removeRules": {
      const list = resolveList(command.list, lists);
      if (!list.ok) return list.failure;
      const ids = resolveRuleRefs(command.rules, list.value);
      if (!ids.ok) return ids.failure;
      return resolved(
        list.value.id,
        ids.value.map((ruleId): ListEdit => ({ type: "removeRule", ruleId })),
      );
    }

    case "deleteList":
    case "setListEnabled": {
      const list = resolveList(command.list, lists);
      return list.ok ? resolved(list.value.id) : list.failure;
    }

    case "changeSetting": {
      const edit = checkSetting(command.edit);
      return edit.ok ? resolved(null) : edit.failure;
    }

    case "changeBreaks": {
      const edit = command.edit;
      const problem = checkBreakEdit(edit);
      if (problem !== null) return { status: "rejected", reason: problem };
      if (edit.type === "setBreakSchedule") {
        const schedule = checkSchedule(edit.schedule);
        if (!schedule.ok) return schedule.failure;
      }
      if (edit.type === "addDeferApp") {
        const app = resolveApp({ kind: "app", value: edit.app, label: edit.name }, installedApps);
        if (!app.ok) return app.failure;
        return {
          status: "resolved",
          listId: null,
          edits: [],
          note: "",
          breakEdit: { type: "addDeferApp", app: app.value.value, name: app.value.label },
        };
      }
      return resolved(null);
    }

    case "relock": {
      const pass = context.activePasses.find((grant) => grant.id === command.passId);
      if (!pass) return { status: "rejected", reason: "That pass has already ended." };
      return resolved(pass.listId.length > 0 ? pass.listId : null);
    }
  }
}
