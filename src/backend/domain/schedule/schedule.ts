/**
 * Weekly schedules.
 *
 * A schedule decides whether a list is enforced right now. Windows are stored
 * in local wall-clock time because that is what the user set them in — a 9am
 * window should stay 9am after a timezone change.
 */

export type ScheduleMode = "always" | "during" | "outside";

export interface ScheduleWindow {
  id: string;
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
  /** 24-hour `HH:MM`. */
  start: string;
  /** 24-hour `HH:MM`. An end at or before the start runs overnight. */
  end: string;
}

export interface Schedule {
  mode: ScheduleMode;
  windows: ScheduleWindow[];
}

export const DEFAULT_SCHEDULE: Schedule = { mode: "always", windows: [] };

export function parseTimeOfDay(time: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function isInWindow(window: ScheduleWindow, now: Date): boolean {
  const start = parseTimeOfDay(window.start);
  const end = parseTimeOfDay(window.end);
  if (start === null || end === null) return false;
  if (window.days.length === 0) return false;
  if (start === end) return false;

  const day = now.getDay();
  const minutes = now.getHours() * 60 + now.getMinutes();

  if (start < end) {
    return window.days.includes(day) && minutes >= start && minutes < end;
  }

  // Overnight: the window belongs to the day it started on, so the tail after
  // midnight has to be credited to yesterday.
  if (window.days.includes(day) && minutes >= start) return true;
  const previousDay = (day + 6) % 7;
  return window.days.includes(previousDay) && minutes < end;
}

export function isInAnyWindow(windows: ScheduleWindow[], now: Date): boolean {
  return windows.some((window) => isInWindow(window, now));
}

export function isScheduleActive(schedule: Schedule, now: Date): boolean {
  if (schedule.mode === "always") return true;

  const inAnyWindow = isInAnyWindow(schedule.windows, now);
  return schedule.mode === "during" ? inAnyWindow : !inAnyWindow;
}
