/**
 * Changing anything goes through one channel: the screen builds a command and
 * the backend runs it as the user — the same commands, edits, and checks an
 * in-app agent uses. The builders below are the screens' vocabulary, like
 * ScreenControl's `GroupEditorActions`: a screen says what it wants and these
 * say it as a command. The command types come straight from the backend's
 * domain layer, so the two can never drift apart.
 */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/ui/components";

import type { Command, RuleSpec } from "@main/domain/commands/app-command";
import type { ListEdit } from "@main/domain/list/list-edit";
import type { SettingEdit } from "@main/domain/settings/setting-edit";

import {
  BLOCKLIST_QUERY_KEY,
  HISTORY_QUERY_KEY,
  errorMessage,
  type BlocklistState,
  type InterventionMode,
  type ListLimits,
  type PassScope,
  type Schedule,
} from "./blocklist";

export type { Command, ListEdit, RuleSpec, SettingEdit };

export interface RunResult {
  state: BlocklistState;
  summary: string;
  /** The list the command touched — for a create, the new list. */
  listId: string | null;
}

/** One mutation per control, so each can show its own pending state. */
export function useCommand() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (command: Command) =>
      window.blocklist.ipc.invoke<RunResult>("blocklist:run", command),
    onSuccess: (result) => {
      queryClient.setQueryData(BLOCKLIST_QUERY_KEY, result.state);
      void queryClient.invalidateQueries({ queryKey: HISTORY_QUERY_KEY });
    },
    onError: (error: unknown) => {
      toast.error(errorMessage(error));
    },
  });
}

export const listCommands = {
  create: (name: string, mode?: InterventionMode): Command => ({
    type: "createList",
    name,
    ...(mode ? { edits: [{ type: "setMode", mode }] } : {}),
  }),

  edit: (listId: string, edits: ListEdit[]): Command => ({
    type: "editList",
    list: { id: listId },
    edits,
  }),

  /** Everything the Options dialog holds. Edits that change nothing are dropped by the reducer. */
  saveOptions: (
    listId: string,
    options: {
      name: string;
      mode: InterventionMode;
      schedule: Schedule;
      instructions: string;
      limits: ListLimits;
      passScope: PassScope;
    },
  ): Command =>
    listCommands.edit(listId, [
      { type: "setName", name: options.name },
      { type: "setMode", mode: options.mode },
      { type: "setSchedule", schedule: options.schedule },
      { type: "setInstructions", instructions: options.instructions },
      { type: "setPassScope", scope: options.passScope },
      ...(Object.keys(options.limits) as Array<keyof ListLimits>).map(
        (key): ListEdit => ({ type: "setLimit", key, value: options.limits[key] }),
      ),
    ]),

  setEnabled: (listId: string, enabled: boolean): Command => ({
    type: "setListEnabled",
    list: { id: listId },
    enabled,
  }),

  addRule: (listId: string, rule: RuleSpec): Command => ({
    type: "addRules",
    list: { id: listId },
    rules: [rule],
  }),

  /** Changes a rule in place; its id, and its place in the list, stay. */
  updateRule: (listId: string, ruleId: string, rule: RuleSpec): Command =>
    listCommands.edit(listId, [{ type: "updateRule", ruleId, ...rule }]),

  removeRule: (listId: string, ruleId: string): Command => ({
    type: "removeRules",
    list: { id: listId },
    rules: [{ id: ruleId }],
  }),

  remove: (listId: string): Command => ({ type: "deleteList", list: { id: listId } }),
};

export const settingCommands = {
  change: (edit: SettingEdit): Command => ({ type: "changeSetting", edit }),
};

export const passCommands = {
  relock: (passId: string): Command => ({ type: "relock", passId }),
};
