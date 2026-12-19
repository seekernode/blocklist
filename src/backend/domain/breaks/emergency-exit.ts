/**
 * The emergency exit: the one way out of a break that works in every skip
 * mode. It's meant to be quick when it matters and awkward on autopilot, so
 * the user types a sentence out by hand, a few times a day at most, and breaks
 * then pause long enough to finish what they were in the middle of.
 *
 * Pure and import-free, so the break screen can check the sentence as it's typed.
 */

export const EMERGENCY_PHRASE = "I need my screen back right now";

export interface EmergencyExitSettings {
  /** Emergency exits allowed per day; 0 turns them off. */
  perDay: number;
  /** How long breaks pause after one. */
  pauseMinutes: number;
}

export const EMERGENCY_RANGES: Record<keyof EmergencyExitSettings, [number, number]> = {
  perDay: [0, 10],
  pauseMinutes: [5, 120],
};

export const DEFAULT_EMERGENCY_EXIT: EmergencyExitSettings = { perDay: 3, pauseMinutes: 30 };

function normalize(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "");
}

/** Typed out, give or take case, spacing and a closing full stop. */
export function matchesEmergencyPhrase(typed: string): boolean {
  return normalize(typed) === normalize(EMERGENCY_PHRASE);
}

export function clampEmergencyExit(value: EmergencyExitSettings): EmergencyExitSettings {
  const clamp = (raw: number, [min, max]: [number, number]) =>
    Math.min(max, Math.max(min, Math.round(raw)));
  return {
    perDay: clamp(value.perDay, EMERGENCY_RANGES.perDay),
    pauseMinutes: clamp(value.pauseMinutes, EMERGENCY_RANGES.pauseMinutes),
  };
}

export function sanitizeEmergencyExit(value: unknown): EmergencyExitSettings {
  if (typeof value !== "object" || value === null) return { ...DEFAULT_EMERGENCY_EXIT };
  const record = value as Record<string, unknown>;
  const number = (raw: unknown, base: number) =>
    typeof raw === "number" && Number.isFinite(raw) ? raw : base;
  return clampEmergencyExit({
    perDay: number(record.perDay, DEFAULT_EMERGENCY_EXIT.perDay),
    pauseMinutes: number(record.pauseMinutes, DEFAULT_EMERGENCY_EXIT.pauseMinutes),
  });
}
