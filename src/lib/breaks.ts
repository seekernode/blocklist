/**
 * Breaks, renderer side: the live view (kept current by `breaks:updated`), the
 * break-in-hand actions, and the words the screens use. Every settings change
 * is a `changeBreaks` command through `useCommand()`, like the lists'.
 */

import * as React from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/ui/components";

import type { BreakEdit } from "@main/domain/breaks/break-edit";
import type { BreakRecord } from "@main/domain/breaks/break-log";
import type {
  BreakKind,
  BreakSettings,
  DeferSignal,
  SkipMode,
} from "@main/domain/breaks/break-settings";
import type { BreaksView } from "@main/domain/breaks/breaks-view";

import { errorMessage } from "./blocklist";
import type { Command } from "./commands";

export type { BreakEdit, BreakKind, BreakRecord, BreakSettings, BreaksView, DeferSignal, SkipMode };

export const BREAKS_QUERY_KEY = ["breaks"] as const;

function ipc() {
  return window.blocklist.ipc;
}

function isBreaksView(value: unknown): value is BreaksView {
  return typeof value === "object" && value !== null && "settings" in value && "phase" in value;
}

export function useBreaks() {
  const queryClient = useQueryClient();

  React.useEffect(() => {
    const apply = (value: unknown) => {
      if (isBreaksView(value)) queryClient.setQueryData(BREAKS_QUERY_KEY, value);
    };
    const offEvent = ipc().on("breaks:updated", (_event, view) => apply(view));
    const offNotification = ipc().onNotification("breaks:updated", (params) => {
      apply(Array.isArray(params) ? params[0] : params);
    });
    return () => {
      offEvent();
      offNotification();
    };
  }, [queryClient]);

  return useQuery({
    queryKey: BREAKS_QUERY_KEY,
    queryFn: () => ipc().invoke<BreaksView>("breaks:get"),
    staleTime: Infinity,
  });
}

export function reportBreakScreenReady() {
  ipc()
    .invoke("breaks:screenReady")
    .catch((error: unknown) => console.error("[breaks] screenReady", error));
}

export interface BreakActionResult {
  ok: boolean;
  message: string;
}

/**
 * Asks the negotiator to let the break in hand go. Postponing and skipping
 * outright are `changeBreaks` commands, like every other change.
 */
export function useBreakNegotiation() {
  return useMutation({
    mutationFn: (reason: string) => ipc().invoke<BreakActionResult>("breaks:negotiate", { reason }),
    onError: (error: unknown) => {
      toast.error(errorMessage(error));
    },
  });
}

export const breakCommands = {
  change: (edit: BreakEdit): Command => ({ type: "changeBreaks", edit }),
};

// -- words ------------------------------------------------------------------

export const BREAK_KIND_LABELS: Record<BreakKind, string> = {
  eye: "Eye break",
  long: "Long break",
};

export const BREAK_KIND_HINTS: Record<BreakKind, string> = {
  eye: "Look at something 20 feet away",
  long: "Stand up and move around",
};

export const SKIP_MODE_LABELS: Record<SkipMode, string> = {
  gentle: "Gentle",
  balanced: "Balanced",
  strict: "Strict",
  negotiate: "Negotiate",
};

export const SKIP_MODE_HINTS: Record<SkipMode, string> = {
  gentle: "Postpone or skip any time",
  balanced: "Postpone twice per break, no skipping",
  strict: "Postpone once per break, no skipping",
  negotiate: "Say why, and the AI negotiator decides",
};

export const DEFER_LABELS: Record<DeferSignal, { label: string; description: string }> = {
  away: {
    label: "I step away",
    description: "Time away from the keyboard counts as the break",
  },
  video: { label: "Video is playing", description: "In a browser, a player, or any app" },
  call: { label: "I'm in a call", description: "Zoom, Teams, FaceTime, Meet and other calls" },
  focus: { label: "Focus is on", description: "Any Focus or Do Not Disturb" },
  apps: {
    label: "These apps are in front",
    description: "Presentations, games, anything you choose",
  },
};

/** Interval and length choices, as Select values. */
export const EVERY_OPTIONS: Record<BreakKind, number[]> = {
  eye: [10, 15, 20, 25, 30, 45, 60],
  long: [30, 45, 60, 75, 90, 120],
};

export const DURATION_OPTIONS: Record<BreakKind, number[]> = {
  eye: [10, 20, 30, 45, 60],
  long: [60, 180, 300, 600, 900],
};

export function formatSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = Math.round(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export const OUTCOME_LABELS: Record<BreakRecord["outcome"], string> = {
  taken: "Taken",
  natural: "Stepped away",
  postponed: "Postponed",
  skipped: "Skipped",
  emergency: "Emergency exit",
};

/** Emergency exit choices, as Select values; 0 is off. */
export const EMERGENCY_PER_DAY_OPTIONS = [0, 1, 2, 3, 5];
export const EMERGENCY_PAUSE_OPTIONS = [15, 30, 45, 60];

export { EMERGENCY_PHRASE, matchesEmergencyPhrase } from "@main/domain/breaks/emergency-exit";

/** "Stepped away after" choices in seconds, as Select values. */
export const AWAY_AFTER_OPTIONS = [60, 90, 120, 180, 300, 600];
export { awayAfterFloor } from "@main/domain/breaks/break-settings";
