/**
 * The tools the in-app agent can call — one catalogue, whatever model runs it.
 * Agents outside the app (the CLI, the MCP server) get this same list from
 * the running app and run it through the same runner, so a tool added here
 * reaches every surface.
 *
 * Every write tool is a thin, model-friendly face on a `Command`: `toCommand`
 * builds the same raw JSON the screens send, and the Rust command layer
 * judges it exactly as it judges the screens. So an agent can do what the
 * screens can and nothing they cannot, and a tool can never hold a rule of
 * its own. The one exception, `request_pass`, sends the block screen's own
 * pass request, which the list's mode and limits decide.
 *
 * Parameters are plain JSON Schema so any provider can be given them: native
 * function calling for OpenAI-compatible endpoints, and the prompt-rendered
 * catalogue the Claude Code model uses.
 *
 * Deliberately missing: the system proxy (it asks for an admin password) and
 * anything about AI providers or keys.
 *
 * Pure: nothing here touches disk or the network.
 */

import { LIMIT_KEYS } from "../list/list-edit.js";
import { INTERVENTION_MODES, RULE_EFFECTS, RULE_KINDS } from "../model/blocklist-model.js";
import { BREAK_KINDS, DEFER_SIGNALS, SKIP_MODES } from "../breaks/break-settings.js";

export type JsonSchema = { [key: string]: unknown };

export type ToolEffect =
  /** Answers from the app's current state. */
  | "readState"
  /** Searches installed macOS apps. */
  | "findApps"
  /** Changes something, through the command layer. */
  | "command"
  /** Asks for a pass the way the block screen does; the list decides. */
  | "requestPass";

export interface AgentTool {
  name: string;
  /** What the row in the transcript says while it runs, e.g. "Adding rules". */
  activity: string;
  description: string;
  parameters: JsonSchema;
  effect: ToolEffect;
  /** For `command` tools: the raw command, before parsing. */
  toCommand?: (input: Record<string, unknown>) => Record<string, unknown>;
}

// ── Schema building blocks ──

const text = (description: string): JsonSchema => ({ type: "string", description });
const flag = (description: string): JsonSchema => ({ type: "boolean", description });
const number = (description: string): JsonSchema => ({ type: "number", description });
const oneOf = (values: readonly string[], description: string): JsonSchema => ({
  type: "string",
  enum: [...values],
  description,
});

function object(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return { type: "object", properties, required, additionalProperties: false };
}

const LIST = text("The list's name as the user knows it, or its id from read_state.");
const MODE = oneOf(
  INTERVENTION_MODES,
  "How the list lets someone through: block = never; reason = a short pass for a written reason; negotiate = the AI negotiator decides; aiCheck = a fast decision model (Jev) settles clear cases in a second and hands unclear ones to the negotiator (needs a decision provider in Settings).",
);
const LIMIT = oneOf(
  LIMIT_KEYS,
  "maxMinutesPerPass = longest single pass, in minutes (0 = no limit); dailyMinutes = unlocked minutes per day for the list, in minutes (0 = no limit); maxPassesPerDay = passes per site or app per day, a count (0 = no limit); reasonPassMinutes = the pass a written reason earns, in minutes; breatheSeconds = wait before the request form opens, in seconds; minReasonLength = shortest reason accepted, in characters.",
);
const LIMIT_VALUE_UNITS =
  "In the limit's unit: minutes, seconds, a count or characters (see limit).";
const RULE_KIND = oneOf(
  RULE_KINDS,
  "domain = a site and all its subdomains; url = one exact page; text = any address containing it; pattern = a wildcard or regular expression; app = a macOS app.",
);
const RULE_VALUE = text(
  "For domain: example.com. For url: the full address. For text: the text. For pattern: a wildcard where * is anything (* alone blocks every website; *.reddit.com matches hosts; with a path, reddit.com/r/* matches whole addresses), or a regular expression between slashes (/reddit\\.com\\/r\\/(funny|pics)/). For app: the app's name or bundle id.",
);
const RULE_EFFECT = oneOf(
  RULE_EFFECTS,
  "block (the default) or allow. An allow rule is an exception to the same list's broader block rules, e.g. allow github.com on a list that blocks every website. Apps can only be blocked.",
);
const RULE: JsonSchema = object({ kind: RULE_KIND, value: RULE_VALUE, effect: RULE_EFFECT }, [
  "kind",
  "value",
]);
const WINDOW: JsonSchema = object(
  {
    days: {
      type: "array",
      items: { type: "integer", minimum: 0, maximum: 6 },
      description: "0 = Sunday … 6 = Saturday.",
    },
    start: text("24-hour HH:MM."),
    end: text("24-hour HH:MM. Earlier than start means it runs overnight."),
  },
  ["days", "start", "end"],
);

const listRef = (input: Record<string, unknown>) => input.list;

const BREAK_KIND = oneOf(
  BREAK_KINDS,
  "eye = a short break to look far away; long = a few minutes to stand up and move.",
);
const breaks = (edit: Record<string, unknown>) => ({ type: "changeBreaks", edit });

export const AGENT_TOOLS: AgentTool[] = [
  // ── Reading ──
  {
    name: "read_state",
    activity: "Reading Block List",
    description:
      "Everything about Block List right now: every list with its id, rules (with ids), schedule, mode and limits; defaults; what is unlocked; recent changes. Call it before acting if you are unsure of a name or id.",
    parameters: object({}),
    effect: "readState",
  },
  {
    name: "find_apps",
    activity: "Looking up apps",
    description:
      "Search the Mac's installed apps by name or bundle id, to block the right one. Returns names with bundle ids.",
    parameters: object({ query: text("Part of the app's name, e.g. 'disc' for Discord.") }, [
      "query",
    ]),
    effect: "findApps",
  },

  // ── Lists ──
  {
    name: "create_list",
    activity: "Creating a list",
    description:
      "Create a new block list, optionally with its way through and first rules. If any rule is refused, nothing is created. Set a schedule or limits afterwards with their own tools.",
    parameters: object(
      { name: text("The new list's name."), mode: MODE, rules: { type: "array", items: RULE } },
      ["name"],
    ),
    effect: "command",
    toCommand: (input) => ({
      type: "createList",
      name: input.name,
      ...(input.mode !== undefined ? { edits: [{ type: "setMode", mode: input.mode }] } : {}),
      ...(input.rules !== undefined ? { rules: input.rules } : {}),
    }),
  },
  {
    name: "add_rules",
    activity: "Adding rules",
    description:
      "Add rules to an existing list: sites, pages, text, patterns or apps to block, or exceptions to allow. Rules already on the list are skipped; to switch one between block and allow, use edit_rule.",
    parameters: object({ list: LIST, rules: { type: "array", items: RULE, minItems: 1 } }, [
      "list",
      "rules",
    ]),
    effect: "command",
    toCommand: (input) => ({ type: "addRules", list: listRef(input), rules: input.rules }),
  },
  {
    name: "remove_rules",
    activity: "Removing rules",
    description: "Remove rules from a list, by their value (e.g. youtube.com, Discord) or rule id.",
    parameters: object(
      { list: LIST, rules: { type: "array", items: { type: "string" }, minItems: 1 } },
      ["list", "rules"],
    ),
    effect: "command",
    toCommand: (input) => ({ type: "removeRules", list: listRef(input), rules: input.rules }),
  },
  {
    name: "edit_rule",
    activity: "Editing a rule",
    description:
      "Change one rule in place: its value, its kind, whether it blocks or allows, or several at once. Prefer this to removing and re-adding. Use the rule id from the state.",
    parameters: object(
      {
        list: LIST,
        ruleId: text("The rule's id from read_state."),
        kind: RULE_KIND,
        value: RULE_VALUE,
        effect: { ...RULE_EFFECT, description: "Leave out to keep the rule's current effect." },
      },
      ["list", "ruleId", "kind", "value"],
    ),
    effect: "command",
    toCommand: (input) => ({
      type: "editList",
      list: listRef(input),
      edits: [
        {
          type: "updateRule",
          ruleId: input.ruleId,
          kind: input.kind,
          value: input.value,
          ...(input.effect !== undefined ? { effect: input.effect } : {}),
        },
      ],
    }),
  },
  {
    name: "update_list",
    activity: "Updating a list",
    description:
      "Rename a list, change how it lets someone through, whether one pass unlocks just what was asked for or the whole list, or replace its instructions for the negotiator. Give only what changes. Instructions are replaced whole: to add to them, include the current ones from the state.",
    parameters: object(
      {
        list: LIST,
        name: text("New name."),
        mode: MODE,
        passScope: oneOf(
          ["entry", "list"],
          "What one pass unlocks: entry = just the app or site asked for, list = everything in the list.",
        ),
        instructions: text(
          "Instructions the negotiator follows for this list only. Empty string clears them.",
        ),
      },
      ["list"],
    ),
    effect: "command",
    toCommand: (input) => ({
      type: "editList",
      list: listRef(input),
      edits: [
        ...(input.name !== undefined ? [{ type: "setName", name: input.name }] : []),
        ...(input.mode !== undefined ? [{ type: "setMode", mode: input.mode }] : []),
        ...(input.passScope !== undefined
          ? [{ type: "setPassScope", scope: input.passScope }]
          : []),
        ...(input.instructions !== undefined
          ? [{ type: "setInstructions", instructions: input.instructions }]
          : []),
      ],
    }),
  },
  {
    name: "set_list_schedule",
    activity: "Changing a schedule",
    description:
      "Set when a list is enforced: always, only during the windows, or at all times outside them. Replaces the list's whole schedule, so include any existing windows to keep.",
    parameters: object(
      {
        list: LIST,
        mode: oneOf(["always", "during", "outside"], "When the list applies."),
        windows: { type: "array", items: WINDOW, description: "Needed for during/outside." },
      },
      ["list", "mode"],
    ),
    effect: "command",
    toCommand: (input) => ({
      type: "editList",
      list: listRef(input),
      edits: [
        { type: "setSchedule", schedule: { mode: input.mode, windows: input.windows ?? [] } },
      ],
    }),
  },
  {
    name: "set_list_limit",
    activity: "Changing a limit",
    description:
      "Set one of a list's own limits. 0 means no limit for maxMinutesPerPass, dailyMinutes and maxPassesPerDay. null makes the list follow the default again.",
    parameters: object(
      {
        list: LIST,
        limit: LIMIT,
        value: {
          type: ["number", "null"],
          description: `${LIMIT_VALUE_UNITS} null makes the list follow the default again.`,
        },
      },
      ["list", "limit", "value"],
    ),
    effect: "command",
    toCommand: (input) => ({
      type: "editList",
      list: listRef(input),
      edits: [{ type: "setLimit", key: input.limit, value: input.value }],
    }),
  },
  {
    name: "set_list_enabled",
    activity: "Switching a list",
    description:
      "Turn one list on or off. An off list blocks nothing until turned back on; other lists keep working.",
    parameters: object({ list: LIST, enabled: flag("On or off.") }, ["list", "enabled"]),
    effect: "command",
    toCommand: (input) => ({
      type: "setListEnabled",
      list: listRef(input),
      enabled: input.enabled,
    }),
  },
  {
    name: "delete_list",
    activity: "Deleting a list",
    description: "Delete a list and all its rules. Only after the user has confirmed.",
    parameters: object({ list: LIST }, ["list"]),
    effect: "command",
    toCommand: (input) => ({ type: "deleteList", list: listRef(input) }),
  },

  // ── Blocking as a whole ──
  {
    name: "set_blocking",
    activity: "Switching blocking",
    description:
      "Turn all blocking on or off, for every list, until turned back on. For a break that ends by itself, use pause_blocking.",
    parameters: object({ enabled: flag("On or off.") }, ["enabled"]),
    effect: "command",
    toCommand: (input) => ({
      type: "changeSetting",
      edit: { type: "setBlocking", enabled: input.enabled },
    }),
  },
  {
    name: "pause_blocking",
    activity: "Pausing blocking",
    description:
      "Pause every list for some minutes; blocking resumes by itself afterwards. At most 720 minutes.",
    parameters: object(
      { minutes: number("How long, in minutes."), reason: text("Why, if the user said.") },
      ["minutes"],
    ),
    effect: "command",
    toCommand: (input) => ({
      type: "changeSetting",
      edit: {
        type: "pauseAll",
        minutes: input.minutes,
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      },
    }),
  },
  {
    name: "resume_blocking",
    activity: "Resuming blocking",
    description: "End a pause now.",
    parameters: object({}),
    effect: "command",
    toCommand: () => ({ type: "changeSetting", edit: { type: "resumeBlocking" } }),
  },
  {
    name: "relock",
    activity: "Relocking",
    description:
      "End an unlocked site's or app's pass early, so it is blocked again now. The pass id is in the state under Unlocked now.",
    parameters: object({ passId: text("The pass id.") }, ["passId"]),
    effect: "command",
    toCommand: (input) => ({ type: "relock", passId: input.passId }),
  },
  {
    name: "request_pass",
    activity: "Asking for a pass",
    description:
      "Ask for a pass so the user can use a blocked app or site for a while, exactly as if they asked on the block screen: the list's own way through decides (block = never; reason = its usual short pass; negotiate or aiCheck = the negotiator judges the reason and picks the minutes), within the list's limits. Name either app or site. Write the reason as the user's need, specific and honest. Only when the user wants the pass.",
    parameters: object(
      {
        app: text("The app's bundle id or name; use find_apps if unsure."),
        site: text("The site's address, e.g. reddit.com or https://reddit.com/r/rust."),
        reason: text("Why the user needs it now, as they would write it on the block screen."),
      },
      ["reason"],
    ),
    effect: "requestPass",
  },
  {
    name: "set_always_blocked_hours",
    activity: "Changing always-blocked hours",
    description:
      "Replace the hours when no list gives a pass at all. Replaces all of them: include the current always-blocked hours from the state that should stay. An empty list removes them all.",
    parameters: object({ windows: { type: "array", items: WINDOW } }, ["windows"]),
    effect: "command",
    toCommand: (input) => ({
      type: "changeSetting",
      edit: { type: "setAlwaysBlockedWindows", windows: input.windows },
    }),
  },

  // ── Breaks ──
  {
    name: "set_breaks_enabled",
    activity: "Switching breaks",
    description:
      "Turn break reminders on or off. When on, Block List dims the screen for an eye break or a long break after enough active time.",
    parameters: object({ enabled: flag("On or off.") }, ["enabled"]),
    effect: "command",
    toCommand: (input) => breaks({ type: "setBreaksEnabled", enabled: input.enabled }),
  },
  {
    name: "set_break_timing",
    activity: "Changing break timing",
    description:
      "Change one kind of break: whether it's on, how many active minutes between breaks, and how long each lasts. Give only what changes.",
    parameters: object(
      {
        kind: BREAK_KIND,
        enabled: flag("Whether this kind of break happens at all."),
        everyMinutes: number("Active minutes between breaks: eye 5–120, long 20–240."),
        durationSeconds: number("How long each break lasts, in seconds: eye 10–300, long 60–1800."),
      },
      ["kind"],
    ),
    effect: "command",
    toCommand: (input) => breaks({ type: "setBreakTiming", ...input }),
  },
  {
    name: "set_break_hold",
    activity: "Changing when breaks wait",
    description:
      "Choose what holds a due break back until it's over. away = time away from the keyboard counts as the break; video = while video plays; call = during calls; focus = while a Focus is on; apps = while the user's chosen apps are in front.",
    parameters: object(
      { signal: oneOf(DEFER_SIGNALS, "Which signal."), enabled: flag("On or off.") },
      ["signal", "enabled"],
    ),
    effect: "command",
    toCommand: (input) =>
      breaks({ type: "setDeferSignal", signal: input.signal, enabled: input.enabled }),
  },
  {
    name: "set_break_skip_mode",
    activity: "Changing how breaks can be put off",
    description:
      "How hard it is to get out of a break: gentle = postpone or skip any time; balanced = postpone twice, no skipping; strict = postpone once, no skipping; negotiate = the user says why and the AI negotiator decides.",
    parameters: object({ mode: oneOf(SKIP_MODES, "The mode.") }, ["mode"]),
    effect: "command",
    toCommand: (input) => breaks({ type: "setSkipMode", mode: input.mode }),
  },
  {
    name: "pause_breaks",
    activity: "Pausing breaks",
    description: "Pause break reminders for some minutes (at most 720); they resume by themselves.",
    parameters: object({ minutes: number("How long, in minutes.") }, ["minutes"]),
    effect: "command",
    toCommand: (input) => breaks({ type: "pauseBreaks", minutes: input.minutes }),
  },
  {
    name: "resume_breaks",
    activity: "Resuming breaks",
    description: "End a pause of break reminders now.",
    parameters: object({}),
    effect: "command",
    toCommand: () => breaks({ type: "resumeBreaks" }),
  },
  {
    name: "set_break_hours",
    activity: "Changing break hours",
    description:
      "When breaks run at all: always, only during the windows, or at all times outside them. Outside, nothing is counted and no break comes. Replaces the whole break schedule; include current windows (in the state) that should stay.",
    parameters: object(
      {
        mode: oneOf(["always", "during", "outside"], "When breaks run."),
        windows: { type: "array", items: WINDOW, description: "Needed for during/outside." },
      },
      ["mode"],
    ),
    effect: "command",
    toCommand: (input) =>
      breaks({
        type: "setBreakSchedule",
        schedule: { mode: input.mode, windows: input.windows ?? [] },
      }),
  },
  {
    name: "add_break_hold_app",
    activity: "Adding an app breaks wait for",
    description:
      "Make breaks wait while an app is in front, e.g. Keynote or a game. Only matters while the apps hold is on.",
    parameters: object({ app: text("The app's name or bundle id; use find_apps if unsure.") }, [
      "app",
    ]),
    effect: "command",
    toCommand: (input) => breaks({ type: "addDeferApp", app: input.app }),
  },
  {
    name: "remove_break_hold_app",
    activity: "Removing an app breaks wait for",
    description: "Stop breaks waiting for an app; name it as it appears under Breaks in the state.",
    parameters: object({ app: text("The app's name or bundle id.") }, ["app"]),
    effect: "command",
    toCommand: (input) => breaks({ type: "removeDeferApp", app: input.app }),
  },
  {
    name: "set_break_negotiator_instructions",
    activity: "Updating break negotiator instructions",
    description:
      "Replace what the negotiator is told when the user asks to put off a break (negotiate skip mode). Replaced whole: to add, include the current instructions from the state. Empty string clears them.",
    parameters: object({ text: text("The full new instructions.") }, ["text"]),
    effect: "command",
    toCommand: (input) => breaks({ type: "setBreakInstructions", instructions: input.text }),
  },
  {
    name: "set_break_screen_hidden",
    activity: "Changing break screen sharing",
    description:
      "Whether the break screen is hidden from screenshots, recordings and screen shares, so people watching a share don't see it. On by default; some meeting apps may still capture it.",
    parameters: object({ hidden: flag("Hidden or visible.") }, ["hidden"]),
    effect: "command",
    toCommand: (input) => breaks({ type: "setHideFromScreenSharing", enabled: input.hidden }),
  },
  {
    name: "set_break_away_after",
    activity: "Changing when you count as stepped away",
    description:
      "How long without keyboard or mouse input counts as stepped away: the active count stops, and time away can count as a break taken. Seconds, 2 min by default; kept at least 30 s above the eye-break length (and never under 60 s), at most 30 min.",
    parameters: object({ seconds: number("Seconds without input.") }, ["seconds"]),
    effect: "command",
    toCommand: (input) => breaks({ type: "setAwayAfter", seconds: input.seconds }),
  },
  {
    name: "set_break_warning",
    activity: "Changing the break warning",
    description:
      "How many seconds the \"break in N seconds\" notification shows before a kind of break starts. 0 turns the warning off, so the break starts straight away. Defaults: eye 10 s, long 30 s; at most 300 s.",
    parameters: object({ kind: BREAK_KIND, seconds: number("Seconds of warning; 0 is none.") }, [
      "kind",
      "seconds",
    ]),
    effect: "command",
    toCommand: (input) => breaks({ type: "setBreakWarning", kind: input.kind, seconds: input.seconds }),
  },
  {
    name: "set_break_emergency_exits",
    activity: "Changing emergency exits",
    description:
      "The emergency exit lets the user end a break in any skip mode by typing a sentence on the break screen; breaks then pause for a while. Set how many a day (0–10, 0 turns it off) and how long breaks pause after one (5–120 min). Give only what changes. Only the user can take one; you can't.",
    parameters: object({
      perDay: number("Emergency exits a day; 0 is off."),
      pauseMinutes: number("Minutes breaks pause afterwards."),
    }),
    effect: "command",
    toCommand: (input) => breaks({ type: "setEmergencyExit", ...input }),
  },
  {
    name: "postpone_break",
    activity: "Postponing a break",
    description:
      "Postpone the break that's due, on screen, or waiting, by some minutes (1–60). Counts against the skip mode's postpones and is refused when none are left. Only when the user asks.",
    parameters: object({ minutes: number("How long, in minutes.") }, ["minutes"]),
    effect: "command",
    toCommand: (input) => breaks({ type: "postponeBreak", minutes: input.minutes }),
  },
  {
    name: "skip_break",
    activity: "Skipping a break",
    description:
      "Skip the break that's due, on screen, or waiting. Refused unless the skip mode allows skipping (gentle). Only when the user asks.",
    parameters: object({}),
    effect: "command",
    toCommand: () => breaks({ type: "skipBreak" }),
  },
  {
    name: "take_break_now",
    activity: "Starting a break",
    description: "Start a break right now. Only when the user asks for one.",
    parameters: object({ kind: BREAK_KIND }, ["kind"]),
    effect: "command",
    toCommand: (input) => breaks({ type: "takeBreakNow", kind: input.kind }),
  },

  // ── Defaults and negotiation ──
  {
    name: "set_default_mode",
    activity: "Changing the default",
    description: "The way through new lists start with. Existing lists are not changed.",
    parameters: object({ mode: MODE }, ["mode"]),
    effect: "command",
    toCommand: (input) => ({
      type: "changeSetting",
      edit: { type: "setDefaultMode", mode: input.mode },
    }),
  },
  {
    name: "set_default_limit",
    activity: "Changing a default limit",
    description: "Change a limit every list follows unless it sets its own.",
    parameters: object({ limit: LIMIT, value: number(LIMIT_VALUE_UNITS) }, ["limit", "value"]),
    effect: "command",
    toCommand: (input) => ({
      type: "changeSetting",
      edit: { type: "setDefaultLimit", key: input.limit, value: input.value },
    }),
  },
  {
    name: "set_house_rules",
    activity: "Updating house rules",
    description:
      "Replace the house rules: what the user is allowed to do, in their words. The negotiator holds them to it. Replaced whole: to add a rule, include the current house rules from the state.",
    parameters: object({ text: text("The full new house rules.") }, ["text"]),
    effect: "command",
    toCommand: (input) => ({
      type: "changeSetting",
      edit: { type: "setHouseRules", text: input.text },
    }),
  },
  {
    name: "set_negotiator_instructions",
    activity: "Updating negotiator instructions",
    description:
      "Replace the extra instructions for how the negotiator behaves on every list (how strict, what to ask). They are added to its built-in instructions, never replacing those. Replaced whole: to add to them, include the current negotiator instructions from the state.",
    parameters: object({ text: text("The full new instructions.") }, ["text"]),
    effect: "command",
    toCommand: (input) => ({
      type: "changeSetting",
      edit: { type: "setExtraInstructions", text: input.text },
    }),
  },
  {
    name: "set_block_screen",
    activity: "Changing the block screen",
    description:
      "Change the title and/or message on the block screen. Give only what changes; the current text is in the state.",
    parameters: object({ title: text("New title."), message: text("New message.") }),
    effect: "command",
    toCommand: (input) => ({
      type: "changeSetting",
      edit: {
        type: "setBlockPage",
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.message !== undefined ? { message: input.message } : {}),
      },
    }),
  },
];

const BY_NAME = new Map(AGENT_TOOLS.map((tool) => [tool.name, tool]));

export function findAgentTool(name: string): AgentTool | null {
  return BY_NAME.get(name) ?? null;
}

/** What a transcript row says for a tool, even one the model invented. */
export function toolActivity(name: string): string {
  return findAgentTool(name)?.activity ?? name.replace(/_/g, " ");
}

/** The catalogue as MCP lists tools, for agents outside the app. */
export function outsideCatalogue(): { name: string; description: string; inputSchema: JsonSchema }[] {
  return AGENT_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters,
  }));
}

export function asInput(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
