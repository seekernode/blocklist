/**
 * A browser-only backend so the screens can be opened and clicked through on
 * the Vite dev server without Tauri. It runs the same TS domain the screens
 * import, keeps everything in memory, and resets on reload.
 */
import { localHandler } from "../backend/handlers";
import type { Command } from "../backend/domain/commands/app-command";
import { parseCommand } from "../backend/domain/commands/command-parser";
import { validateCommand } from "../backend/domain/commands/command-validator";
import { applyListCommand, type ListCommand } from "../backend/domain/commands/list-commands";
import { isListActive } from "../backend/domain/engine/block-decision";
import { createDefaultConfig, type BlocklistConfig } from "../backend/domain/model/blocklist-model";
import type { Grant } from "../backend/domain/passes/pass-ledger";
import { applySettingEdit, describeSettingEdit } from "../backend/domain/settings/settings-reducer";
import { applyBreakEdit, describeBreakEdit, isSettingsEdit } from "../backend/domain/breaks/break-edit";
import { INITIAL_CLOCK, takeBreakNow, type BreakClock } from "../backend/domain/breaks/break-engine";
import { DEFAULT_BREAK_SETTINGS, type BreakSettings } from "../backend/domain/breaks/break-settings";
import type { BreakRecord } from "../backend/domain/breaks/break-log";
import { buildBreaksView } from "../backend/domain/breaks/breaks-view";
import { publish, subscribe } from "./events";
import { nativeTheme } from "./theme";
import type { BlocklistAPI, BridgeIpc, Handler } from "./types";

const MINUTE = 60_000;

const APPS = [
  { name: "Discord", bundleId: "com.hnc.Discord", path: "/Applications/Discord.app" },
  { name: "Slack", bundleId: "com.tinyspeck.slackmacgap", path: "/Applications/Slack.app" },
  { name: "Steam", bundleId: "com.valvesoftware.steam", path: "/Applications/Steam.app" },
  { name: "Calculator", bundleId: "com.apple.calculator", path: "/System/Applications/Calculator.app" },
  { name: "Messages", bundleId: "com.apple.MobileSMS", path: "/System/Applications/Messages.app" },
  { name: "Music", bundleId: "com.apple.Music", path: "/System/Applications/Music.app" },
  { name: "Safari", bundleId: "com.apple.Safari", path: "/Applications/Safari.app" },
];

let config: BlocklistConfig = createDefaultConfig();
let grants: Grant[] = [];
let breakSettings: BreakSettings = { ...DEFAULT_BREAK_SETTINGS, enabled: true };
let clock: BreakClock = INITIAL_CLOCK;
const breakLog: BreakRecord[] = [];
let loginItem = { openAtLogin: false, requiresApproval: false };

function grant(partial: Partial<Grant> & Pick<Grant, "kind" | "target" | "label" | "minutes">, startedAgoMin: number): Grant {
  const startedAt = Date.now() - startedAgoMin * MINUTE;
  return {
    id: crypto.randomUUID(),
    listId: "",
    companion: false,
    source: "reason",
    reason: "",
    verdict: "",
    startedAt,
    expiresAt: startedAt + partial.minutes * MINUTE,
    ...partial,
  };
}

function run(command: Command): { summary: string; listId: string | null } {
  const validation = validateCommand(command, {
    lists: config.lists,
    installedApps: APPS,
    activePasses: activeGrants(),
  });
  if (validation.status === "rejected") throw new Error(validation.reason);
  if (validation.status === "needsClarification") throw new Error(validation.question);

  switch (command.type) {
    case "changeSetting": {
      const edit = command.edit;
      if (edit.type === "pauseAll") {
        grants.push(grant({ kind: "global", target: "", label: "Everything", source: "pause", minutes: Math.round(edit.minutes), reason: edit.reason ?? "" }, 0));
      } else if (edit.type === "resumeBlocking") {
        grants = grants.map((g) => (g.kind === "global" && g.expiresAt > Date.now() ? { ...g, expiresAt: Date.now() } : g));
      } else {
        config = applySettingEdit(config, edit);
      }
      return { summary: describeSettingEdit(edit), listId: null };
    }
    case "relock": {
      grants = grants.map((g) => (g.id === command.passId ? { ...g, expiresAt: Date.now() } : g));
      return { summary: "Relocked.", listId: validation.listId };
    }
    case "changeBreaks": {
      const edit = validation.breakEdit ?? command.edit;
      if (isSettingsEdit(edit)) breakSettings = applyBreakEdit(breakSettings, edit);
      else if (edit.type === "takeBreakNow") clock = takeBreakNow(clock, breakSettings, edit.kind ?? "eye", Date.now()).clock;
      publish("breaks:updated", breaksView());
      return { summary: describeBreakEdit(edit), listId: null };
    }
    default: {
      const change = applyListCommand(config, command as ListCommand, validation);
      config = change.config;
      return { summary: change.summary, listId: change.listId };
    }
  }
}

function activeGrants(now = Date.now()): Grant[] {
  return grants.filter((g) => g.expiresAt > now).sort((a, b) => b.expiresAt - a.expiresAt);
}

function state() {
  const now = new Date();
  return {
    enabled: config.enabled,
    systemProxyEnabled: config.systemProxyEnabled,
    lists: config.lists.map((list) => ({ ...list, activeNow: isListActive(list, now) })),
    blockPage: config.blockPage,
    policy: config.policy,
    activeGrants: activeGrants(now.getTime()),
    proxyPort: 7654,
    proxyError: null,
    automationError: null,
  };
}

function breaksView() {
  return buildBreaksView(breakSettings, clock, breakLog, Date.now());
}

function seed(): void {
  const created: Record<string, string> = {};
  const steps: Array<[string, Command]> = [
    [
      "Social",
      {
        type: "createList",
        name: "Social",
        edits: [{ type: "setMode", mode: "negotiate" }],
        rules: [
          { kind: "domain", value: "reddit.com" },
          { kind: "domain", value: "x.com" },
          { kind: "domain", value: "instagram.com" },
          { kind: "pattern", value: "*.tiktok.com" },
          { kind: "app", value: "com.hnc.Discord", label: "Discord" },
          { kind: "domain", value: "old.reddit.com", effect: "allow" },
        ],
      },
    ],
    [
      "Work hours",
      {
        type: "createList",
        name: "Work hours",
        edits: [
          { type: "setMode", mode: "reason" },
          {
            type: "setSchedule",
            schedule: { mode: "during", windows: [{ id: "w1", days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" }] },
          },
        ],
        rules: [
          { kind: "domain", value: "youtube.com" },
          { kind: "text", value: "news" },
          { kind: "app", value: "com.valvesoftware.steam", label: "Steam" },
        ],
      },
    ],
    ["Hard block", { type: "createList", name: "Hard block", edits: [{ type: "setMode", mode: "block" }], rules: [{ kind: "url", value: "https://news.ycombinator.com/" }] }],
  ];
  for (const [name, command] of steps) created[name] = run(command).listId ?? "";
  config = { ...config, enabled: true };

  grants = [
    grant({ kind: "site", target: "reddit.com", label: "reddit.com", listId: created.Social, minutes: 10, source: "ai", reason: "Checking a thread a colleague linked about Tauri windows", verdict: "Fine, 10 minutes." }, 4),
    grant({ kind: "site", target: "youtube.com", label: "youtube.com", listId: created["Work hours"], minutes: 15, reason: "Conference talk for work" }, 95),
    grant({ kind: "app", target: "com.hnc.discord", label: "Discord", listId: created.Social, minutes: 5, source: "reason", reason: "Reply to the team" }, 180),
    grant({ kind: "global", target: "", label: "Everything", source: "pause", minutes: 15 }, 60 * 26),
  ];
  // `#on-break` in the URL starts a break, so the break window has something to show.
  if (window.location.hash.includes("on-break")) clock = takeBreakNow(clock, breakSettings, "eye", Date.now()).clock;
  breakLog.push({ atMs: Date.now() - 50 * MINUTE, kind: "eye", outcome: "taken" } as unknown as BreakRecord);
}

const HANDLERS: Record<string, Handler> = {
  "blocklist:getState": () => state(),
  "blocklist:run": (raw) => {
    const parsed = parseCommand(raw);
    if (!parsed.ok) throw new Error(parsed.error);
    const result = run(parsed.command);
    const next = state();
    publish("blocklist:updated", next);
    return { state: next, ...result };
  },
  "blocklist:getHistory": () => [...grants].sort((a, b) => b.startedAt - a.startedAt),
  "blocklist:listApps": () => APPS,
  "blocklist:checkUrl": () => false,
  "breaks:get": () => breaksView(),
  "breaks:screenReady": () => null,
  "aiStore:read": () => null,
  "aiStore:write": () => null,
  "secrets:read": () => ({}),
  "secrets:write": () => null,
  "app:getInfo": () => ({ name: "Block List", version: "0.1.0" }),
  "app:getLoginItem": () => loginItem,
  "app:setLoginItem": (enabled) => {
    loginItem = { openAtLogin: Boolean(enabled), requiresApproval: false };
    return loginItem;
  },
  "window:openSettings": (section) => {
    window.open(`/settings.html${typeof section === "string" ? `#${section}` : ""}`, "settings", "width=720,height=560");
  },
  "window:closeSettings": () => window.close(),
  "window:closeHeadsUp": () => null,
  "commands:execute": (raw) => HANDLERS["blocklist:run"](raw),
  "commands:state": () => state(),
  "commands:log": () => [],
  "intervention:requestPass": () => ({ decision: "deny", minutes: 0, message: "Passes need the app." }),
  "log:write": (entry) => console.info("[log]", entry),
};

const ipc: BridgeIpc = {
  async invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    const handler = localHandler(channel) ?? HANDLERS[channel];
    if (!handler) throw new Error(`No mock handler for ${channel}`);
    return structuredClone(await handler(...args)) as T;
  },
  send(channel, ...args) {
    void ipc.invoke(channel, ...args);
  },
  on: (channel, callback) => subscribe(channel, (payload) => callback({ channel, ports: [] }, payload)),
  once(channel, callback) {
    const off = subscribe(channel, (payload) => {
      off();
      callback({ channel, ports: [] }, payload);
    });
    return off;
  },
  onNotification: (channel, callback) => subscribe(channel, callback),
  isConnected: () => true,
  waitForReady: async () => {},
  disconnect: () => {},
};

export function createMockAPI(): BlocklistAPI {
  seed();
  console.info("[bridge] Mock backend: changes live in memory until reload.");
  return { ipc, nativeTheme, shell: { beep: () => {} } };
}
