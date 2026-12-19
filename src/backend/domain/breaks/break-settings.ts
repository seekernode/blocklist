/**
 * What the user set up for breaks — a Time Out–style reminder to look away and
 * stand up, with Stretchly as the reference for the rhythm and the "don't
 * interrupt me" signals.
 *
 * Two kinds of break: a short eye break (look 20 feet away) and a long break
 * (stand up). Each has its own rhythm, counted in *active* minutes — time away
 * from the keyboard doesn't count, and enough of it counts as the break itself.
 *
 * Pure: nothing here touches disk or the network.
 */

import { isRecord, sanitizeSchedule } from "../model/blocklist-model.js";
import { DEFAULT_SCHEDULE, type Schedule } from "../schedule/schedule.js";
import {
  DEFAULT_EMERGENCY_EXIT,
  sanitizeEmergencyExit,
  type EmergencyExitSettings,
} from "./emergency-exit.js";

export type BreakKind = "eye" | "long";
export const BREAK_KINDS: BreakKind[] = ["eye", "long"];

/**
 * How hard it is to get out of a break:
 * - gentle: postpone or skip any time.
 * - balanced: postpone twice per break, no skipping.
 * - strict: postpone once, no skipping.
 * - negotiate: say why, and the AI negotiator decides (postpone, skip, or no).
 */
export type SkipMode = "gentle" | "balanced" | "strict" | "negotiate";
export const SKIP_MODES: SkipMode[] = ["gentle", "balanced", "strict", "negotiate"];

/** Postpones allowed per break; null is unlimited. Negotiate goes through the negotiator. */
export const POSTPONE_LIMITS: Record<SkipMode, number | null> = {
  gentle: null,
  balanced: 2,
  strict: 1,
  negotiate: 0,
};

export const CAN_SKIP: Record<SkipMode, boolean> = {
  gentle: true,
  balanced: false,
  strict: false,
  negotiate: false,
};

/** What can hold a break back until it's over. */
export type DeferSignal = "away" | "video" | "call" | "focus" | "apps";
export const DEFER_SIGNALS: DeferSignal[] = ["away", "video", "call", "focus", "apps"];

export interface BreakTiming {
  enabled: boolean;
  /** Active minutes between breaks of this kind. */
  everyMinutes: number;
  durationSeconds: number;
}

export interface DeferApp {
  bundleId: string;
  name: string;
}

export interface BreakSettings {
  enabled: boolean;
  eye: BreakTiming;
  long: BreakTiming;
  /** When breaks run at all; outside it nothing is counted. */
  schedule: Schedule;
  /** `away` credits time away as a break; the rest hold a due break until they end. */
  defer: Record<DeferSignal, boolean>;
  /** Apps that hold a break back while they're in front. */
  deferApps: DeferApp[];
  skipMode: SkipMode;
  /** What the negotiator is told about this user's breaks. */
  instructions: string;
  /** Keep the break screen out of screenshots, recordings and screen shares. */
  hideFromScreenSharing: boolean;
  /** The typed-sentence way out that works in every skip mode. */
  emergency: EmergencyExitSettings;
  /**
   * No keyboard or mouse input this long counts as stepped away: the count
   * stops, and time away can be credited as a break.
   */
  awayAfterSeconds: number;
  /** Eye breaks close in one click whatever the skip mode, logged as skipped. */
  softEye: boolean;
  /**
   * How long the "break in N seconds" notification shows before each kind
   * starts; 0 starts the break with no warning.
   */
  warnSeconds: Record<BreakKind, number>;
}

export const DEFAULT_WARN_SECONDS: Record<BreakKind, number> = { eye: 10, long: 30 };
export const WARN_SECONDS_RANGE: [number, number] = [0, 300];

export function clampWarnSeconds(seconds: number): number {
  return clamp(seconds, WARN_SECONDS_RANGE);
}

export function warningMs(settings: BreakSettings, kind: BreakKind): number {
  return settings.warnSeconds[kind] * 1000;
}

export const BREAK_RANGES: Record<
  BreakKind,
  { everyMinutes: [number, number]; durationSeconds: [number, number] }
> = {
  eye: { everyMinutes: [5, 120], durationSeconds: [10, 300] },
  long: { everyMinutes: [20, 240], durationSeconds: [60, 1800] },
};

export const MAX_BREAK_INSTRUCTIONS = 1000;

export const DEFAULT_AWAY_AFTER_SECONDS = 120;
export const MAX_AWAY_AFTER_SECONDS = 1800;
/**
 * At or below the eye-break length, any quiet reading or thinking was logged
 * as an eye break taken, so the threshold stays at least this far above it.
 */
const AWAY_AFTER_MARGIN_SECONDS = 30;
const MIN_AWAY_AFTER_SECONDS = 60;

/** The lowest away threshold allowed with an eye break of this length. */
export function awayAfterFloor(eyeDurationSeconds: number): number {
  return Math.max(MIN_AWAY_AFTER_SECONDS, eyeDurationSeconds + AWAY_AFTER_MARGIN_SECONDS);
}

export function clampAwayAfter(seconds: number, eyeDurationSeconds: number): number {
  return clamp(seconds, [awayAfterFloor(eyeDurationSeconds), MAX_AWAY_AFTER_SECONDS]);
}

/** The away threshold the engine uses, never under the floor, however the settings were built. */
export function awayAfterMs(settings: BreakSettings): number {
  return Math.max(settings.awayAfterSeconds, awayAfterFloor(settings.eye.durationSeconds)) * 1000;
}

export const DEFAULT_BREAK_SETTINGS: BreakSettings = {
  // Off until the user turns it on: a full-screen break nobody asked for is hostile.
  enabled: false,
  eye: { enabled: true, everyMinutes: 20, durationSeconds: 20 },
  long: { enabled: true, everyMinutes: 60, durationSeconds: 300 },
  schedule: { ...DEFAULT_SCHEDULE },
  defer: { away: true, video: true, call: true, focus: true, apps: true },
  deferApps: [],
  skipMode: "balanced",
  instructions: "",
  hideFromScreenSharing: true,
  emergency: { ...DEFAULT_EMERGENCY_EXIT },
  awayAfterSeconds: DEFAULT_AWAY_AFTER_SECONDS,
  softEye: false,
  warnSeconds: { ...DEFAULT_WARN_SECONDS },
};

function clamp(value: number, [min, max]: [number, number]): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function clampTiming(kind: BreakKind, timing: BreakTiming): BreakTiming {
  const range = BREAK_RANGES[kind];
  return {
    enabled: timing.enabled,
    everyMinutes: clamp(timing.everyMinutes, range.everyMinutes),
    durationSeconds: clamp(timing.durationSeconds, range.durationSeconds),
  };
}

function sanitizeTiming(kind: BreakKind, value: unknown): BreakTiming {
  const fallback = DEFAULT_BREAK_SETTINGS[kind];
  if (!isRecord(value)) return { ...fallback };
  const number = (raw: unknown, base: number) =>
    typeof raw === "number" && Number.isFinite(raw) ? raw : base;
  return clampTiming(kind, {
    enabled: typeof value.enabled === "boolean" ? value.enabled : fallback.enabled,
    everyMinutes: number(value.everyMinutes, fallback.everyMinutes),
    durationSeconds: number(value.durationSeconds, fallback.durationSeconds),
  });
}

export function sanitizeBreakSettings(value: unknown): BreakSettings {
  if (!isRecord(value)) return structuredClone(DEFAULT_BREAK_SETTINGS);

  const defer = isRecord(value.defer) ? value.defer : {};
  const deferApps = Array.isArray(value.deferApps)
    ? value.deferApps.flatMap((entry): DeferApp[] =>
        isRecord(entry) && typeof entry.bundleId === "string" && entry.bundleId.length > 0
          ? [
              {
                bundleId: entry.bundleId,
                name: typeof entry.name === "string" ? entry.name : entry.bundleId,
              },
            ]
          : [],
      )
    : [];

  const eye = sanitizeTiming("eye", value.eye);
  return {
    enabled: value.enabled === true,
    eye,
    long: sanitizeTiming("long", value.long),
    schedule: sanitizeSchedule(value.schedule),
    defer: Object.fromEntries(
      DEFER_SIGNALS.map((signal) => [
        signal,
        typeof defer[signal] === "boolean" ? defer[signal] : DEFAULT_BREAK_SETTINGS.defer[signal],
      ]),
    ) as Record<DeferSignal, boolean>,
    deferApps,
    skipMode: SKIP_MODES.includes(value.skipMode as SkipMode)
      ? (value.skipMode as SkipMode)
      : DEFAULT_BREAK_SETTINGS.skipMode,
    instructions:
      typeof value.instructions === "string"
        ? value.instructions.trim().slice(0, MAX_BREAK_INSTRUCTIONS)
        : "",
    hideFromScreenSharing:
      typeof value.hideFromScreenSharing === "boolean"
        ? value.hideFromScreenSharing
        : DEFAULT_BREAK_SETTINGS.hideFromScreenSharing,
    emergency: sanitizeEmergencyExit(value.emergency),
    awayAfterSeconds: clampAwayAfter(
      typeof value.awayAfterSeconds === "number" && Number.isFinite(value.awayAfterSeconds)
        ? value.awayAfterSeconds
        : DEFAULT_BREAK_SETTINGS.awayAfterSeconds,
      eye.durationSeconds,
    ),
    softEye: typeof value.softEye === "boolean" ? value.softEye : DEFAULT_BREAK_SETTINGS.softEye,
    warnSeconds: sanitizeWarnSeconds(value.warnSeconds),
  };
}

function sanitizeWarnSeconds(value: unknown): Record<BreakKind, number> {
  const raw = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return Object.fromEntries(
    BREAK_KINDS.map((kind) => {
      const seconds = raw[kind];
      return [
        kind,
        typeof seconds === "number" && Number.isFinite(seconds)
          ? clampWarnSeconds(seconds)
          : DEFAULT_WARN_SECONDS[kind],
      ];
    }),
  ) as Record<BreakKind, number>;
}
