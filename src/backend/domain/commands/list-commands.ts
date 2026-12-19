/**
 * Applies a validated list command to the config and says what happened.
 *
 * Folds edits through the one reducer, so the result is exactly what the list
 * screen would have produced. ScreenControl does this inside its executor; it
 * lives here so the whole path from command to new config runs without a disk.
 *
 * Pure: nothing here touches disk or the network.
 */

import { randomUUID } from "crypto";

import type { BlockList, BlocklistConfig } from "../model/blocklist-model.js";
import { applyListEdits } from "../list/list-edit-reducer.js";
import { newList } from "../list/list-sections.js";
import { describeListEdit, describeRule, joinWords } from "../list/list-summaries.js";
import type { Command } from "./app-command.js";
import type { Validation } from "./command-validator.js";

export type ListCommand = Exclude<
  Command,
  { type: "changeSetting" } | { type: "changeBreaks" } | { type: "relock" }
>;

export interface ListChange {
  config: BlocklistConfig;
  listId: string;
  summary: string;
}

type Resolved = Extract<Validation, { status: "resolved" }>;

function replaceList(config: BlocklistConfig, next: BlockList): BlocklistConfig {
  return { ...config, lists: config.lists.map((list) => (list.id === next.id ? next : list)) };
}

function findList(config: BlocklistConfig, id: string | null): BlockList {
  const list = config.lists.find((entry) => entry.id === id);
  if (!list) throw new Error("That list no longer exists.");
  return list;
}

export function applyListCommand(
  config: BlocklistConfig,
  command: ListCommand,
  resolved: Resolved,
  makeId: () => string = randomUUID,
): ListChange {
  switch (command.type) {
    case "createList": {
      const base = newList("", config.policy.defaultMode, makeId);
      const { list, changed } = applyListEdits(base, resolved.edits, makeId);
      const settings = changed
        .filter((change) => change.edit.type !== "setName" && change.edit.type !== "addRule")
        .map((change) => describeListEdit(change.edit, change.before));
      const rules = list.rules.map(describeRule);
      const summary =
        `Created list “${list.name}”` +
        (rules.length > 0 ? ` blocking ${joinWords(rules)}` : "") +
        (settings.length > 0 ? `; ${settings.join(", ")}` : "") +
        ".";
      return { config: { ...config, lists: [...config.lists, list] }, listId: list.id, summary };
    }

    case "editList": {
      const before = findList(config, resolved.listId);
      const { list, changed } = applyListEdits(before, resolved.edits, makeId);
      const phrases = changed.map((change) => describeListEdit(change.edit, change.before));
      const summary =
        phrases.length === 0
          ? `No changes to “${before.name}”.`
          : `Changed “${list.name}”: ${phrases.join(", ")}.`;
      return { config: replaceList(config, list), listId: list.id, summary };
    }

    case "addRules":
    case "removeRules": {
      const before = findList(config, resolved.listId);
      const { list } = applyListEdits(before, resolved.edits, makeId);
      const summary =
        command.type === "addRules"
          ? `Added ${joinWords(difference(list, before).map(describeRule))} to “${list.name}”${resolved.note}.`
          : `Removed ${joinWords(difference(before, list).map(describeRule))} from “${list.name}”.`;
      return { config: replaceList(config, list), listId: list.id, summary };
    }

    case "deleteList": {
      const list = findList(config, resolved.listId);
      return {
        config: { ...config, lists: config.lists.filter((entry) => entry.id !== list.id) },
        listId: list.id,
        summary: `Deleted list “${list.name}”.`,
      };
    }

    case "setListEnabled": {
      const list = findList(config, resolved.listId);
      const state = command.enabled ? "on" : "off";
      return {
        config: replaceList(config, { ...list, enabled: command.enabled }),
        listId: list.id,
        summary:
          list.enabled === command.enabled
            ? `“${list.name}” was already ${state}.`
            : `Turned “${list.name}” ${state}.`,
      };
    }
  }
}

/** Rules in `a` that are not in `b`. */
function difference(a: BlockList, b: BlockList) {
  const ids = new Set(b.rules.map((rule) => rule.id));
  return a.rules.filter((rule) => !ids.has(rule.id));
}
