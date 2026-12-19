/**
 * One change to breaks, as the Breaks screen, the menu bar and the in-app
 * agent all express it — the breaks counterpart of `SettingEdit`.
 *
 * Settings edits fold onto `BreakSettings` here. The rest (`pauseBreaks`,
 * `resumeBreaks`, `takeBreakNow`) act on the running clock, which only the
 * break service holds.
 *
 * Pure: nothing here touches disk or the network.
 */

import type { Schedule } from "../schedule/schedule.js";
import { describeSchedule, joinWords } from "../list/list-summaries.js";
import {
  clampAwayAfter,
  clampTiming,
  clampWarnSeconds,
  MAX_BREAK_INSTRUCTIONS,
  type BreakKind,
  type BreakSettings,
  type DeferApp,
  type DeferSignal,
  type SkipMode,
} from "./break-settings.js";
import {
  clampEmergencyExit,
  EMERGENCY_PHRASE,
  EMERGENCY_RANGES,
  matchesEmergencyPhrase,
} from "./emergency-exit.js";

export type BreakEdit =
  | { type: "setBreaksEnabled"; enabled: boolean }
  | {
      type: "setBreakTiming";
      kind: BreakKind;
      enabled?: boolean;
      everyMinutes?: number;
      durationSeconds?: number;
    }
  | { type: "setBreakSchedule"; schedule: Schedule }
  | { type: "setDeferSignal"; signal: DeferSignal; enabled: boolean }
  | { type: "setDeferApps"; apps: DeferApp[] }
  /** `app` is a name or bundle id; the validator resolves it to the installed app. */
  | { type: "addDeferApp"; app: string; name?: string }
  /** Matches the app's name or bundle id, case-insensitively. */
  | { type: "removeDeferApp"; app: string }
  | { type: "setSkipMode"; mode: SkipMode }
  | { type: "setBreakInstructions"; instructions: string }
  | { type: "setHideFromScreenSharing"; enabled: boolean }
  /** Idle time that counts as stepped away; held above the eye-break length. */
  | { type: "setAwayAfter"; seconds: number }
  /** Eye breaks close in one click, whatever the skip mode. */
  | { type: "setSoftEye"; enabled: boolean }
  /** Seconds of notice before this kind of break starts; 0 gives none. */
  | { type: "setBreakWarning"; kind: BreakKind; seconds: number }
  /** perDay 0 turns emergency exits off. Give only what changes. */
  | { type: "setEmergencyExit"; perDay?: number; pauseMinutes?: number }
  | { type: "pauseBreaks"; minutes: number }
  | { type: "resumeBreaks" }
  | { type: "takeBreakNow"; kind: BreakKind }
  /** The break in hand, within the skip mode's own limits. */
  | { type: "postponeBreak"; minutes: number }
  | { type: "skipBreak" }
  /** Ends the break in hand whatever the skip mode; the user only, with the sentence typed out. */
  | { type: "emergencyExit"; phrase: string };

/** Edits that act on the running clock rather than the saved settings. */
export type BreakRuntimeEdit = Extract<
  BreakEdit,
  {
    type:
      | "pauseBreaks"
      | "resumeBreaks"
      | "takeBreakNow"
      | "postponeBreak"
      | "skipBreak"
      | "emergencyExit";
  }
>;

export type BreakSettingsEdit = Exclude<BreakEdit, BreakRuntimeEdit>;

export const MAX_BREAK_PAUSE_MINUTES = 720;
export const MAX_POSTPONE_MINUTES = 60;

const RUNTIME_TYPES = new Set<BreakEdit["type"]>([
  "pauseBreaks",
  "resumeBreaks",
  "takeBreakNow",
  "postponeBreak",
  "skipBreak",
  "emergencyExit",
]);

export function isSettingsEdit(edit: BreakEdit): edit is BreakSettingsEdit {
  return !RUNTIME_TYPES.has(edit.type);
}

function sameApp(app: DeferApp, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return app.bundleId.toLowerCase() === needle || app.name.toLowerCase() === needle;
}

function uniqueApps(apps: DeferApp[]): DeferApp[] {
  const seen = new Set<string>();
  return apps.filter((app) => {
    const key = app.bundleId.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function applyBreakEdit(settings: BreakSettings, edit: BreakSettingsEdit): BreakSettings {
  switch (edit.type) {
    case "setBreaksEnabled":
      return { ...settings, enabled: edit.enabled };
    case "setBreakTiming": {
      const current = settings[edit.kind];
      const next = {
        ...settings,
        [edit.kind]: clampTiming(edit.kind, {
          enabled: edit.enabled ?? current.enabled,
          everyMinutes: edit.everyMinutes ?? current.everyMinutes,
          durationSeconds: edit.durationSeconds ?? current.durationSeconds,
        }),
      };
      return {
        ...next,
        awayAfterSeconds: clampAwayAfter(next.awayAfterSeconds, next.eye.durationSeconds),
      };
    }
    case "setBreakSchedule":
      return { ...settings, schedule: edit.schedule };
    case "setDeferSignal":
      return { ...settings, defer: { ...settings.defer, [edit.signal]: edit.enabled } };
    case "setDeferApps":
      return { ...settings, deferApps: uniqueApps(edit.apps) };
    case "addDeferApp":
      return {
        ...settings,
        deferApps: uniqueApps([
          ...settings.deferApps,
          { bundleId: edit.app, name: edit.name ?? edit.app },
        ]),
      };
    case "removeDeferApp":
      return {
        ...settings,
        deferApps: settings.deferApps.filter((app) => !sameApp(app, edit.app)),
      };
    case "setSkipMode":
      return { ...settings, skipMode: edit.mode };
    case "setBreakInstructions":
      return {
        ...settings,
        instructions: edit.instructions.trim().slice(0, MAX_BREAK_INSTRUCTIONS),
      };
    case "setHideFromScreenSharing":
      return { ...settings, hideFromScreenSharing: edit.enabled };
    case "setSoftEye":
      return { ...settings, softEye: edit.enabled };
    case "setBreakWarning":
      return {
        ...settings,
        warnSeconds: { ...settings.warnSeconds, [edit.kind]: clampWarnSeconds(edit.seconds) },
      };
    case "setAwayAfter":
      return {
        ...settings,
        awayAfterSeconds: clampAwayAfter(edit.seconds, settings.eye.durationSeconds),
      };
    case "setEmergencyExit":
      return {
        ...settings,
        emergency: clampEmergencyExit({
          perDay: edit.perDay ?? settings.emergency.perDay,
          pauseMinutes: edit.pauseMinutes ?? settings.emergency.pauseMinutes,
        }),
      };
  }
}

export const BREAK_KIND_WORDS: Record<BreakKind, string> = { eye: "eye break", long: "long break" };

export const SKIP_MODE_WORDS: Record<SkipMode, string> = {
  gentle: "gentle (postpone or skip any time)",
  balanced: "balanced (postpone twice, no skipping)",
  strict: "strict (postpone once, no skipping)",
  negotiate: "negotiate (the AI decides)",
};

export const DEFER_WORDS: Record<DeferSignal, string> = {
  away: "time away counts as a break",
  video: "wait while video plays",
  call: "wait during calls",
  focus: "wait while Focus is on",
  apps: "wait while chosen apps are in front",
};

/** "20 s", "5 min", "1 min 30 s". */
export function describeSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

export function describeBreakEdit(edit: BreakEdit): string {
  switch (edit.type) {
    case "setBreaksEnabled":
      return edit.enabled ? "Turned breaks on." : "Turned breaks off.";
    case "setBreakTiming": {
      const parts: string[] = [];
      if (edit.enabled !== undefined) parts.push(edit.enabled ? "on" : "off");
      if (edit.everyMinutes !== undefined) parts.push(`every ${edit.everyMinutes} min`);
      if (edit.durationSeconds !== undefined)
        parts.push(`for ${describeSeconds(edit.durationSeconds)}`);
      return `Set the ${BREAK_KIND_WORDS[edit.kind]}: ${joinWords(parts)}.`;
    }
    case "setBreakSchedule":
      return `Breaks run ${describeSchedule(edit.schedule)}.`;
    case "setDeferSignal":
      return `${edit.enabled ? "Turned on" : "Turned off"}: ${DEFER_WORDS[edit.signal]}.`;
    case "setDeferApps":
      return edit.apps.length === 0
        ? "No apps hold breaks back."
        : `Breaks wait while ${joinWords(edit.apps.map((app) => app.name))} ${edit.apps.length === 1 ? "is" : "are"} in front.`;
    case "addDeferApp":
      return `Breaks wait while ${edit.name ?? edit.app} is in front.`;
    case "removeDeferApp":
      return `Breaks no longer wait for ${edit.app}.`;
    case "setSkipMode":
      return `Getting out of a break: ${SKIP_MODE_WORDS[edit.mode]}.`;
    case "setBreakInstructions":
      return edit.instructions.trim().length > 0
        ? "Updated the break negotiator's instructions."
        : "Cleared the break negotiator's instructions.";
    case "setHideFromScreenSharing":
      return edit.enabled
        ? "The break screen is hidden from screen sharing."
        : "The break screen shows in screen sharing.";
    case "setSoftEye":
      return edit.enabled
        ? "Eye breaks now close in one click."
        : "Eye breaks follow the skip mode again.";
    case "setBreakWarning": {
      const seconds = clampWarnSeconds(edit.seconds);
      const breaks = edit.kind === "eye" ? "Eye breaks" : "Long breaks";
      return seconds === 0
        ? `${breaks} now start with no warning.`
        : `${breaks} now warn ${describeSeconds(seconds)} ahead.`;
    }
    case "setAwayAfter":
      return `No input for ${describeSeconds(Math.round(edit.seconds))} now counts as stepped away.`;
    case "setEmergencyExit": {
      const parts: string[] = [];
      if (edit.perDay !== undefined) {
        parts.push(
          edit.perDay <= 0
            ? "off"
            : `${Math.round(edit.perDay)} a day`,
        );
      }
      if (edit.pauseMinutes !== undefined) {
        parts.push(`then breaks pause ${Math.round(edit.pauseMinutes)} min`);
      }
      return `Emergency exits: ${joinWords(parts)}.`;
    }
    case "emergencyExit":
      return "Used an emergency exit.";
    case "pauseBreaks":
      return `Paused breaks for ${edit.minutes} min.`;
    case "resumeBreaks":
      return "Resumed breaks.";
    case "takeBreakNow":
      return `Started ${edit.kind === "eye" ? "an" : "a"} ${BREAK_KIND_WORDS[edit.kind]}.`;
    case "postponeBreak":
      return `Postponed the break ${Math.round(edit.minutes)} min.`;
    case "skipBreak":
      return "Skipped the break.";
  }
}

/** Refuses edits that could never work; null when the edit is fine. */
export function checkBreakEdit(edit: BreakEdit): string | null {
  if (edit.type === "pauseBreaks") {
    const minutes = Math.round(edit.minutes);
    if (minutes < 1 || minutes > MAX_BREAK_PAUSE_MINUTES) {
      return `Pause breaks for between 1 and ${MAX_BREAK_PAUSE_MINUTES} minutes.`;
    }
  }
  if (edit.type === "postponeBreak") {
    const minutes = Math.round(edit.minutes);
    if (minutes < 1 || minutes > MAX_POSTPONE_MINUTES) {
      return `Postpone a break for between 1 and ${MAX_POSTPONE_MINUTES} minutes.`;
    }
  }
  if (edit.type === "setEmergencyExit") {
    const [minDay, maxDay] = EMERGENCY_RANGES.perDay;
    const [minPause, maxPause] = EMERGENCY_RANGES.pauseMinutes;
    if (edit.perDay !== undefined && (edit.perDay < minDay || edit.perDay > maxDay)) {
      return `Allow between ${minDay} and ${maxDay} emergency exits a day.`;
    }
    if (
      edit.pauseMinutes !== undefined &&
      (edit.pauseMinutes < minPause || edit.pauseMinutes > maxPause)
    ) {
      return `Pause breaks for between ${minPause} and ${maxPause} minutes after an emergency exit.`;
    }
  }
  if (edit.type === "emergencyExit" && !matchesEmergencyPhrase(edit.phrase)) {
    return `Type "${EMERGENCY_PHRASE}" to use an emergency exit.`;
  }
  if (edit.type === "setBreakSchedule" && edit.schedule.mode !== "always") {
    if (edit.schedule.windows.length === 0) return "A schedule needs at least one time window.";
  }
  return null;
}
