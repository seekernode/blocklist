/**
 * Everything a screen or the agent needs to know about breaks, as one value,
 * and a plain-text rendering of it for the agent's state.
 *
 * Pure: nothing here touches disk or the network.
 */

import { describeSchedule } from "../list/list-summaries.js";
import {
  canSkip,
  nextBreak,
  pendingKind,
  postponesLeft,
  type BreakClock,
  type BreakPhase,
} from "./break-engine.js";
import { BREAK_KIND_WORDS, DEFER_WORDS, describeSeconds, SKIP_MODE_WORDS } from "./break-edit.js";
import { ideaFor, type BreakIdea } from "./break-ideas.js";
import { summarizeDay, type BreakDay, type BreakRecord } from "./break-log.js";
import { DEFER_SIGNALS, type BreakKind, type BreakSettings } from "./break-settings.js";

export interface BreaksView {
  settings: BreakSettings;
  phase: BreakPhase;
  pausedUntilMs: number | null;
  /** If the user keeps working without a pause. */
  next: { kind: BreakKind; atMs: number } | null;
  /** Null is unlimited. */
  postponesLeft: number | null;
  canSkip: boolean;
  /** Emergency exits still allowed today; 0 when they're off or used up. */
  emergencyLeft: number;
  /** What to do during the break on screen, if one is. */
  idea: BreakIdea | null;
  today: BreakDay;
  /** Today's records, newest first. */
  recent: BreakRecord[];
}

export function startOfDayMs(nowMs: number): number {
  const day = new Date(nowMs);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

export function buildBreaksView(
  settings: BreakSettings,
  clock: BreakClock,
  log: BreakRecord[],
  nowMs: number,
): BreaksView {
  const since = startOfDayMs(nowMs);
  const today = summarizeDay(log, since);
  const paused = clock.pausedUntilMs !== null && clock.pausedUntilMs > nowMs;
  return {
    settings,
    phase: clock.phase,
    pausedUntilMs: paused ? clock.pausedUntilMs : null,
    next: settings.enabled && !paused ? nextBreak(clock, settings, nowMs) : null,
    postponesLeft: postponesLeft(clock, settings),
    canSkip: canSkip(settings, pendingKind(clock)),
    emergencyLeft: Math.max(0, settings.emergency.perDay - today.emergency),
    idea:
      clock.phase.type === "onBreak" ? ideaFor(clock.phase.kind, clock.phase.startedAtMs) : null,
    today,
    recent: log.filter((record) => record.atMs >= since).reverse(),
  };
}

function minutesFrom(nowMs: number, atMs: number): string {
  return `${Math.max(0, Math.round((atMs - nowMs) / 60_000))} min`;
}

/** A few lines for the agent's state. */
export function renderBreaksState(view: BreaksView, nowMs: number): string {
  const { settings } = view;
  const lines = ["## Breaks"];
  if (!settings.enabled) {
    lines.push("Breaks: off.");
  } else {
    const phase = view.phase;
    const status =
      view.pausedUntilMs !== null
        ? `paused for ${minutesFrom(nowMs, view.pausedUntilMs)}`
        : phase.type === "onBreak"
          ? `on a ${BREAK_KIND_WORDS[phase.kind]} now`
          : phase.type === "deferred"
            ? `a ${BREAK_KIND_WORDS[phase.kind]} is waiting because ${phase.reason}`
            : view.next
              ? `next ${BREAK_KIND_WORDS[view.next.kind]} in about ${minutesFrom(nowMs, view.next.atMs)}`
              : "no break kinds on";
    lines.push(`Breaks: on; ${status}.`);
  }
  for (const kind of ["eye", "long"] as const) {
    const timing = settings[kind];
    lines.push(
      `- ${BREAK_KIND_WORDS[kind]}: ${timing.enabled ? `every ${timing.everyMinutes} active min for ${describeSeconds(timing.durationSeconds)}` : "off"}`,
    );
  }
  lines.push(`- runs ${describeSchedule(settings.schedule)}`);
  lines.push(
    `- holds: ${DEFER_SIGNALS.map((signal) => `${DEFER_WORDS[signal]} ${settings.defer[signal] ? "on" : "off"}`).join("; ")}`,
  );
  const warn = (seconds: number) => (seconds === 0 ? "none" : describeSeconds(seconds));
  lines.push(
    `- warning before a break: eye ${warn(settings.warnSeconds.eye)}, long ${warn(settings.warnSeconds.long)}`,
  );
  lines.push(
    `- stepped away after: ${describeSeconds(settings.awayAfterSeconds)} without keyboard or mouse input`,
  );
  if (settings.deferApps.length > 0) {
    lines.push(`- waits for apps: ${settings.deferApps.map((app) => app.name).join(", ")}`);
  }
  lines.push(`- getting out of a break: ${SKIP_MODE_WORDS[settings.skipMode]}`);
  lines.push(
    settings.emergency.perDay > 0
      ? `- emergency exits (user only, typed on the break screen, any mode): ${settings.emergency.perDay} a day, ${view.emergencyLeft} left today; breaks then pause ${settings.emergency.pauseMinutes} min`
      : "- emergency exits: off",
  );
  lines.push(
    `- break screen in screen shares: ${settings.hideFromScreenSharing ? "hidden" : "visible"}`,
  );
  if (settings.instructions.trim().length > 0) {
    lines.push(
      `- break negotiator instructions: ${settings.instructions.trim().replace(/\s+/g, " ")}`,
    );
  }
  const day = view.today;
  lines.push(
    `- today: ${day.taken} taken, ${day.natural} by stepping away, ${day.postponed} postponed, ${day.skipped} skipped, ${day.emergency} emergency exits`,
  );
  return lines.join("\n");
}
