/**
 * The break clock: a pure state machine stepped once a second by the break
 * service, the way Stretchly's `BreaksPlanner` drives its scheduler.
 *
 * - Only *active* time counts. Away from the keyboard for the "away after"
 *   setting (2 min by default) or more, or a locked screen, stops the count.
 * - Away long enough counts as the break itself (a "natural break"): long
 *   enough for an eye break resets the eye count; long enough for a long break
 *   resets both.
 * - A due break first gets a short heads-up, then starts. While something
 *   holds it back (video, a call, Focus, a chosen app) it waits, as long as
 *   that lasts, and starts once it's over.
 * - A long break also counts as an eye break.
 *
 * `tick` and the actions return the next clock plus the events the service
 * acts on (show the heads-up, open the break screen, log it, …).
 *
 * Pure: nothing here touches disk or the network.
 */

import {
  awayAfterMs,
  POSTPONE_LIMITS,
  CAN_SKIP,
  warningMs,
  type BreakKind,
  type BreakSettings,
} from "./break-settings.js";

/** A gap between ticks this long means the Mac slept: treat it as time away. */
const SLEEP_GAP_MS = 30_000;

export type BreakPhase =
  | { type: "working" }
  | { type: "deferred"; kind: BreakKind; reason: string; sinceMs: number }
  | { type: "warning"; kind: BreakKind; endsAtMs: number }
  | { type: "onBreak"; kind: BreakKind; startedAtMs: number; endsAtMs: number };

export interface BreakClock {
  /** Active time since the last eye (or long) break. */
  eyeActiveMs: number;
  /** Active time since the last long break. */
  longActiveMs: number;
  /** A postponed break isn't due again before this. */
  postponedUntilMs: number | null;
  /** Postpones spent on the break now due; reset when a break is taken or skipped. */
  postponesUsed: number;
  pausedUntilMs: number | null;
  /** When the current stretch away began, or null while active. */
  awaySinceMs: number | null;
  phase: BreakPhase;
  lastTickMs: number | null;
}

export const INITIAL_CLOCK: BreakClock = {
  eyeActiveMs: 0,
  longActiveMs: 0,
  postponedUntilMs: null,
  postponesUsed: 0,
  pausedUntilMs: null,
  awaySinceMs: null,
  phase: { type: "working" },
  lastTickMs: null,
};

export interface ActivityInput {
  idleSeconds: number;
  locked: boolean;
  /** Why a due break should wait right now, or null. From `activity-signals.ts`. */
  holdReason: string | null;
  /** Whether the break schedule covers this moment. */
  inHours: boolean;
}

export type BreakOutcome =
  | "taken"
  | "skipped"
  | "postponed"
  | "natural"
  | "emergency"
  | "cancelled";

export type BreakEvent =
  | { type: "warn"; kind: BreakKind; endsAtMs: number }
  | { type: "cancelWarning" }
  | { type: "hold"; kind: BreakKind; reason: string }
  | { type: "start"; kind: BreakKind; endsAtMs: number }
  | { type: "end"; kind: BreakKind; outcome: BreakOutcome; detail?: string };

export interface Step {
  clock: BreakClock;
  events: BreakEvent[];
}

/** The break that's due now, ignoring postpones; long wins because it covers the eye break. */
function dueKind(clock: BreakClock, settings: BreakSettings): BreakKind | null {
  if (settings.long.enabled && clock.longActiveMs >= settings.long.everyMinutes * 60_000) {
    return "long";
  }
  if (settings.eye.enabled && clock.eyeActiveMs >= settings.eye.everyMinutes * 60_000) {
    return "eye";
  }
  return null;
}

/** Counts after a break of `kind` is over, however it ended. */
function afterBreak(clock: BreakClock, kind: BreakKind): BreakClock {
  return {
    ...clock,
    eyeActiveMs: 0,
    longActiveMs: kind === "long" ? 0 : clock.longActiveMs,
    postponedUntilMs: null,
    postponesUsed: 0,
    phase: { type: "working" },
  };
}

function endEvents(clock: BreakClock, outcome: BreakOutcome): BreakEvent[] {
  const phase = clock.phase;
  if (phase.type === "onBreak") return [{ type: "end", kind: phase.kind, outcome }];
  if (phase.type === "warning") return [{ type: "cancelWarning" }];
  return [];
}

export function tick(
  clock: BreakClock,
  settings: BreakSettings,
  input: ActivityInput,
  nowMs: number,
): Step {
  const gap = clock.lastTickMs === null ? 0 : Math.max(0, nowMs - clock.lastTickMs);
  const slept = gap >= SLEEP_GAP_MS;
  let next: BreakClock = { ...clock, lastTickMs: nowMs };
  const events: BreakEvent[] = [];

  const paused = next.pausedUntilMs !== null && nowMs < next.pausedUntilMs;
  if (next.pausedUntilMs !== null && !paused) next = { ...next, pausedUntilMs: null };

  // Off, paused, or outside the hours: nothing counts, and nothing is shown.
  if (!settings.enabled || paused || !input.inHours) {
    events.push(...endEvents(next, "cancelled"));
    return { clock: { ...next, phase: { type: "working" }, awaySinceMs: null }, events };
  }

  // Away: idle, locked, or asleep since the last tick.
  const away = slept || input.locked || input.idleSeconds * 1000 >= awayAfterMs(settings);
  if (away && next.awaySinceMs === null) {
    const since = slept ? (clock.lastTickMs ?? nowMs) : nowMs - input.idleSeconds * 1000;
    next = { ...next, awaySinceMs: Math.min(since, nowMs) };
  } else if (!away && next.awaySinceMs !== null) {
    next = { ...next, awaySinceMs: null };
  }
  const awayMs = next.awaySinceMs === null ? 0 : nowMs - next.awaySinceMs;

  // A break in progress runs to its end, whatever else happens.
  if (next.phase.type === "onBreak") {
    if (nowMs >= next.phase.endsAtMs) {
      events.push({ type: "end", kind: next.phase.kind, outcome: "taken" });
      next = afterBreak(next, next.phase.kind);
    }
    return { clock: next, events };
  }

  // Time away long enough is the break.
  if (settings.defer.away && away) {
    const longDone =
      settings.long.enabled &&
      next.longActiveMs > 0 &&
      awayMs >= settings.long.durationSeconds * 1000;
    const eyeDone = next.eyeActiveMs > 0 && awayMs >= settings.eye.durationSeconds * 1000;
    if (longDone || eyeDone) {
      const kind: BreakKind = longDone ? "long" : "eye";
      events.push(...endEvents(next, "natural"));
      events.push({ type: "end", kind, outcome: "natural" });
      next = afterBreak(next, kind);
    }
  }

  if (!away) {
    const counted = Math.min(gap, SLEEP_GAP_MS);
    next = {
      ...next,
      eyeActiveMs: next.eyeActiveMs + counted,
      longActiveMs: next.longActiveMs + counted,
    };
  }

  const postponed = next.postponedUntilMs !== null && nowMs < next.postponedUntilMs;
  const due = postponed ? null : dueKind(next, settings);
  const phase = next.phase;

  if (due === null) {
    if (phase.type === "warning") events.push({ type: "cancelWarning" });
    return { clock: { ...next, phase: { type: "working" } }, events };
  }

  if (input.holdReason !== null) {
    if (phase.type === "warning") events.push({ type: "cancelWarning" });
    const already = phase.type === "deferred" && phase.reason === input.holdReason;
    if (!already) events.push({ type: "hold", kind: due, reason: input.holdReason });
    const sinceMs = phase.type === "deferred" ? phase.sinceMs : nowMs;
    return {
      clock: { ...next, phase: { type: "deferred", kind: due, reason: input.holdReason, sinceMs } },
      events,
    };
  }

  // Nobody to remind: wait until they're back.
  if (away) return { clock: next, events };

  if (phase.type === "warning") {
    if (nowMs < phase.endsAtMs) return { clock: next, events };
    return startBreak(next, settings, phase.kind, nowMs, events);
  }

  const leadMs = warningMs(settings, due);
  if (leadMs === 0) return startBreak(next, settings, due, nowMs, events);
  const endsAtMs = nowMs + leadMs;
  events.push({ type: "warn", kind: due, endsAtMs });
  return { clock: { ...next, phase: { type: "warning", kind: due, endsAtMs } }, events };
}

function startBreak(
  clock: BreakClock,
  settings: BreakSettings,
  kind: BreakKind,
  nowMs: number,
  events: BreakEvent[] = [],
): Step {
  const endsAtMs = nowMs + settings[kind].durationSeconds * 1000;
  return {
    clock: { ...clock, phase: { type: "onBreak", kind, startedAtMs: nowMs, endsAtMs } },
    events: [...events, { type: "start", kind, endsAtMs }],
  };
}

// -- actions ----------------------------------------------------------------

/** The break the user is being asked to take: on screen, about to be, or held back. */
export function pendingKind(clock: BreakClock): BreakKind | null {
  const phase = clock.phase;
  return phase.type === "working" ? null : phase.kind;
}

export function takeBreakNow(
  clock: BreakClock,
  settings: BreakSettings,
  kind: BreakKind,
  nowMs: number,
): Step {
  if (clock.phase.type === "onBreak") return { clock, events: [] };
  const events: BreakEvent[] = clock.phase.type === "warning" ? [{ type: "cancelWarning" }] : [];
  return startBreak({ ...clock, pausedUntilMs: null }, settings, kind, nowMs, events);
}

/** Postpones left for the pending break; null is unlimited. */
export function postponesLeft(clock: BreakClock, settings: BreakSettings): number | null {
  const limit = POSTPONE_LIMITS[settings.skipMode];
  return limit === null ? null : Math.max(0, limit - clock.postponesUsed);
}

/** Whether a break of `kind` can be skipped; `null` asks about breaks in general. */
export function canSkip(settings: BreakSettings, kind: BreakKind | null): boolean {
  return CAN_SKIP[settings.skipMode] || (kind === "eye" && settings.softEye);
}

/**
 * Puts the pending break off. `force` is for a postpone the negotiator
 * granted, which doesn't spend one of the mode's own.
 */
export function postponeBreak(
  clock: BreakClock,
  settings: BreakSettings,
  minutes: number,
  nowMs: number,
  force = false,
): Step | { refused: string } {
  const kind = pendingKind(clock);
  if (kind === null) return { refused: "There's no break to postpone." };
  if (!force) {
    const left = postponesLeft(clock, settings);
    if (left !== null && left <= 0) return { refused: "No postpones left for this break." };
  }
  const events = endEvents(clock, "postponed");
  if (clock.phase.type !== "onBreak") {
    events.push({ type: "end", kind, outcome: "postponed" });
  }
  return {
    clock: {
      ...clock,
      postponedUntilMs: nowMs + Math.max(1, Math.round(minutes)) * 60_000,
      postponesUsed: clock.postponesUsed + (force ? 0 : 1),
      phase: { type: "working" },
    },
    events: events.map((event) =>
      event.type === "end" ? { ...event, detail: `${Math.round(minutes)} min` } : event,
    ),
  };
}

/** Skips the pending break; it counts as over. `force` is for a granted skip. */
export function skipBreak(
  clock: BreakClock,
  settings: BreakSettings,
  force = false,
): Step | { refused: string } {
  const kind = pendingKind(clock);
  if (kind === null) return { refused: "There's no break to skip." };
  if (!force && !canSkip(settings, kind)) return { refused: "This break can't be skipped." };
  const events = endEvents(clock, "skipped");
  if (clock.phase.type !== "onBreak") events.push({ type: "end", kind, outcome: "skipped" });
  return { clock: afterBreak(clock, kind), events };
}

/**
 * Ends the pending break whatever the skip mode, and pauses breaks so the user
 * can finish what they were doing. The daily limit is the service's to check.
 */
export function emergencyExit(
  clock: BreakClock,
  pauseMinutes: number,
  nowMs: number,
): Step | { refused: string } {
  const kind = pendingKind(clock);
  if (kind === null) return { refused: "There's no break to get out of." };
  const detail = `Breaks paused ${Math.round(pauseMinutes)} min`;
  const events = endEvents(clock, "emergency");
  if (clock.phase.type !== "onBreak") events.push({ type: "end", kind, outcome: "emergency" });
  return {
    clock: { ...afterBreak(clock, kind), pausedUntilMs: nowMs + Math.round(pauseMinutes) * 60_000 },
    events: events.map((event) => (event.type === "end" ? { ...event, detail } : event)),
  };
}

export function pauseBreaks(clock: BreakClock, minutes: number, nowMs: number): Step {
  return {
    clock: {
      ...clock,
      pausedUntilMs: nowMs + Math.round(minutes) * 60_000,
      phase: { type: "working" },
    },
    events: endEvents(clock, "cancelled"),
  };
}

export function resumeBreaks(clock: BreakClock): BreakClock {
  return { ...clock, pausedUntilMs: null };
}

/**
 * When the next break would come if the user kept working without pause.
 * Null when no break kind is on.
 */
export function nextBreak(
  clock: BreakClock,
  settings: BreakSettings,
  nowMs: number,
): { kind: BreakKind; atMs: number } | null {
  const candidates: Array<{ kind: BreakKind; atMs: number }> = [];
  if (settings.long.enabled) {
    candidates.push({
      kind: "long",
      atMs: nowMs + Math.max(0, settings.long.everyMinutes * 60_000 - clock.longActiveMs),
    });
  }
  if (settings.eye.enabled) {
    candidates.push({
      kind: "eye",
      atMs: nowMs + Math.max(0, settings.eye.everyMinutes * 60_000 - clock.eyeActiveMs),
    });
  }
  if (candidates.length === 0) return null;
  // A long break due at the same time as an eye break replaces it.
  candidates.sort((a, b) => a.atMs - b.atMs || (a.kind === "long" ? -1 : 1));
  const first = candidates[0];
  const postponed = clock.postponedUntilMs;
  return postponed !== null && postponed > first.atMs ? { ...first, atMs: postponed } : first;
}
