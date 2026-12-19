/**
 * Folds a `ListEdit` onto a list by dispatching to the one function it names.
 *
 * The switch is exhaustive: adding a `ListEdit` variant without a branch here
 * is a type error. This module carries no rules of its own; keep it that way.
 *
 * Pure: nothing here touches disk or the network.
 */

import { randomUUID } from "crypto";

import type { BlockList } from "../model/blocklist-model.js";
import type { ListEdit } from "./list-edit.js";
import {
  withInstructions,
  withLimit,
  withMode,
  withName,
  withPassScope,
  withSchedule,
} from "./list-sections.js";
import { addRule, removeRule, updateRule } from "./rule-set.js";

export function applyListEdit(
  list: BlockList,
  edit: ListEdit,
  makeId: () => string = randomUUID,
): BlockList {
  switch (edit.type) {
    case "setName":
      return withName(list, edit.name);
    case "setMode":
      return withMode(list, edit.mode);
    case "setSchedule":
      return withSchedule(list, edit.schedule, makeId);
    case "setInstructions":
      return withInstructions(list, edit.instructions);
    case "setPassScope":
      return withPassScope(list, edit.scope);
    case "setLimit":
      return withLimit(list, edit.key, edit.value);
    case "addRule": {
      const rules = addRule(list.rules, edit.kind, edit.value, edit.label, makeId, edit.effect);
      return rules === list.rules ? list : { ...list, rules };
    }
    case "updateRule": {
      const rules = updateRule(
        list.rules,
        edit.ruleId,
        edit.kind,
        edit.value,
        edit.label,
        edit.effect,
      );
      return rules === list.rules ? list : { ...list, rules };
    }
    case "removeRule": {
      const rules = removeRule(list.rules, edit.ruleId);
      return rules === list.rules ? list : { ...list, rules };
    }
    default:
      return assertNever(edit);
  }
}

function assertNever(edit: never): never {
  throw new Error(`Unhandled list edit: ${JSON.stringify(edit)}`);
}

export interface EditOutcome {
  list: BlockList;
  /** The edits that actually changed something, in order, each with the list it was applied to. */
  changed: Array<{ edit: ListEdit; before: BlockList }>;
}

/** Folds every edit in order. Edits that change nothing are left out of `changed`. */
export function applyListEdits(
  list: BlockList,
  edits: ListEdit[],
  makeId: () => string = randomUUID,
): EditOutcome {
  let current = list;
  const changed: EditOutcome["changed"] = [];

  for (const edit of edits) {
    const next = applyListEdit(current, edit, makeId);
    if (JSON.stringify(next) !== JSON.stringify(current)) changed.push({ edit, before: current });
    current = next;
  }
  return { list: current, changed };
}
