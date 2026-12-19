/**
 * What the screens or an agent can ask Block List to do — ScreenControl's
 * `AppCommand`.
 *
 * A command never carries a rule of its own. List changes are the same
 * `ListEdit`s the list screen builds, and setting changes the same
 * `SettingEdit`s the settings screens build. The variants beyond "edit a list"
 * and "change a setting" exist only because a caller names things the way a
 * person does — a list called "Morning Hook", an app called "Discord" — and
 * `command-validator.ts` resolves those names.
 *
 * Pure: nothing here touches disk or the network.
 */

import type { RuleEffect, RuleKind } from "../model/blocklist-model.js";
import type { ListEdit } from "../list/list-edit.js";
import type { SettingEdit } from "../settings/setting-edit.js";
import type { BreakEdit } from "../breaks/break-edit.js";

/** Who issued a command. Recorded in the action log. */
export type Actor = "user" | "agent";

/** How a caller points at a list: by stable id, or by the name the user knows it by. */
export type ListRef = { id: string } | { name: string };

/**
 * A rule as stated, before it is canonical. For apps, `value` may be a bundle id
 * or an app's name; the validator resolves names against installed apps.
 */
export interface RuleSpec {
  kind: RuleKind;
  value: string;
  label?: string;
  /** Block (the default) or allow. */
  effect?: RuleEffect;
}

/** Points at an existing rule: by id, or by its value or label. */
export type RuleRef = { id: string } | { value: string };

export type Command =
  /** Create a list called `name`, apply `edits`, then add `rules`. */
  | { type: "createList"; name: string; edits?: ListEdit[]; rules?: RuleSpec[] }
  | { type: "editList"; list: ListRef; edits: ListEdit[] }
  | { type: "addRules"; list: ListRef; rules: RuleSpec[] }
  | { type: "removeRules"; list: ListRef; rules: RuleRef[] }
  | { type: "deleteList"; list: ListRef }
  | { type: "setListEnabled"; list: ListRef; enabled: boolean }
  | { type: "changeSetting"; edit: SettingEdit }
  /** Break settings, or pause / resume / take a break now. */
  | { type: "changeBreaks"; edit: BreakEdit }
  /** End a live pass early. */
  | { type: "relock"; passId: string };

export type CommandType = Command["type"];

export const COMMAND_TYPES: CommandType[] = [
  "createList",
  "editList",
  "addRules",
  "removeRules",
  "deleteList",
  "setListEnabled",
  "changeSetting",
  "changeBreaks",
  "relock",
];
