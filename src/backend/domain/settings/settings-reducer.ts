/**
 * The rules for every config-backed setting. Each clamp and each derived field
 * lives in the branch that writes the field, so the settings screens and the
 * agent cannot disagree about what a value means. The switch is exhaustive: a
 * new `ConfigSettingEdit` without a branch here is a type error.
 *
 * ScreenControl keeps these in `SettingsWriter`; they are split out here so the
 * rules run without a disk, and `data/config/settings-writer.ts` just persists
 * what this returns.
 *
 * Pure: nothing here touches disk or the network.
 */

import {
  DEFAULT_BLOCK_PAGE,
  LIMIT_RANGES,
  MAX_CUSTOM_INSTRUCTIONS,
  type BlocklistConfig,
  type InterventionPolicy,
  type ListLimits,
} from "../model/blocklist-model.js";
import {
  describeLimitValue,
  describeMinutes,
  describeWindow,
  limitLabel,
  MODE_WORDS,
} from "../list/list-summaries.js";
import type { ConfigSettingEdit, SettingEdit } from "./setting-edit.js";

type NumericPolicyField =
  | "maxMinutesPerPass"
  | "maxPassesPerSitePerDay"
  | "dailyTotalMinutes"
  | "reasonPassMinutes"
  | "breatheSeconds"
  | "minReasonLength";

/** Where each list limit's default lives in the policy. */
export const DEFAULT_LIMIT_FIELDS: Record<keyof ListLimits, NumericPolicyField> = {
  maxMinutesPerPass: "maxMinutesPerPass",
  maxPassesPerDay: "maxPassesPerSitePerDay",
  dailyMinutes: "dailyTotalMinutes",
  reasonPassMinutes: "reasonPassMinutes",
  breatheSeconds: "breatheSeconds",
  minReasonLength: "minReasonLength",
};

function clampLimit(key: keyof ListLimits, value: number): number {
  const [min, max] = LIMIT_RANGES[key];
  return Math.min(max, Math.max(min, Math.round(value)));
}

function withPolicy(config: BlocklistConfig, patch: Partial<InterventionPolicy>): BlocklistConfig {
  return { ...config, policy: { ...config.policy, ...patch } };
}

export function applySettingEdit(
  config: BlocklistConfig,
  edit: ConfigSettingEdit,
): BlocklistConfig {
  switch (edit.type) {
    case "setBlocking":
      // Blocking off must take the system proxy with it. Leaving the proxy on
      // would keep routing every request through us while blocking nothing.
      return edit.enabled
        ? { ...config, enabled: true }
        : { ...config, enabled: false, systemProxyEnabled: false };

    case "setSystemProxy":
      return { ...config, systemProxyEnabled: edit.enabled };

    case "setAlwaysBlockedWindows":
      return withPolicy(config, {
        alwaysBlockedWindows: edit.windows.map((window) => ({
          ...window,
          days: [...new Set(window.days)].sort((a, b) => a - b),
        })),
      });

    case "setDefaultMode":
      return withPolicy(config, { defaultMode: edit.mode });

    case "setDefaultLimit": {
      // Minimum 0 for the caps: 0 is NO_LIMIT, and clamping it to 1 would turn
      // "no ceiling" into a one-minute ceiling.
      const policy = { ...config.policy };
      policy[DEFAULT_LIMIT_FIELDS[edit.key]] = clampLimit(edit.key, edit.value);
      return { ...config, policy };
    }

    case "setHouseRules":
      return withPolicy(config, { houseRules: edit.text.trim() });

    case "setHeadsUpMinutes":
      return withPolicy(config, { headsUpMinutes: clampHeadsUp(edit.minutes) });

    case "setExtraInstructions":
      return withPolicy(config, {
        customInstructions: edit.text.trim().slice(0, MAX_CUSTOM_INSTRUCTIONS),
      });

    case "setBlockPage": {
      // A blank title falls back to the default; a blank message is allowed.
      const title = edit.title?.trim() ?? config.blockPage.title;
      const message = edit.message?.trim() ?? config.blockPage.message;
      return {
        ...config,
        blockPage: { title: title.length > 0 ? title : DEFAULT_BLOCK_PAGE.title, message },
      };
    }

    default:
      return assertNever(edit);
  }
}

function assertNever(edit: never): never {
  throw new Error(`Unhandled setting edit: ${JSON.stringify(edit)}`);
}

function onOff(enabled: boolean): string {
  return enabled ? "on" : "off";
}

/** One line for the action log. */
export function describeSettingEdit(edit: SettingEdit): string {
  switch (edit.type) {
    case "setBlocking":
      return `Turned blocking ${onOff(edit.enabled)}.`;
    case "setSystemProxy":
      return `Turned the system proxy ${onOff(edit.enabled)}.`;
    case "pauseAll":
      return `Paused blocking for ${describeMinutes(Math.round(edit.minutes))}.`;
    case "resumeBlocking":
      return "Resumed blocking.";
    case "setAlwaysBlockedWindows":
      return edit.windows.length === 0
        ? "Cleared the always-blocked hours."
        : `Always-blocked hours → ${edit.windows.map(describeWindow).join("; ")}.`;
    case "setDefaultMode":
      return `Default for new lists → ${MODE_WORDS[edit.mode]}.`;
    case "setDefaultLimit": {
      const value = clampLimit(edit.key, edit.value);
      return `Default ${limitLabel(edit.key)} → ${describeLimitValue(edit.key, value)}.`;
    }
    case "setHeadsUpMinutes": {
      const minutes = clampHeadsUp(edit.minutes);
      return minutes === 0
        ? "No heads-up before scheduled blocks."
        : `Heads-up ${minutes} min before a scheduled block starts.`;
    }
    case "setHouseRules":
      return edit.text.trim().length > 0 ? "Updated the house rules." : "Cleared the house rules.";
    case "setExtraInstructions":
      return edit.text.trim().length > 0
        ? "Updated the negotiator's extra instructions."
        : "Cleared the negotiator's extra instructions.";
    case "setBlockPage":
      return "Updated the block screen.";
  }
}

function clampHeadsUp(minutes: number): number {
  return Math.min(60, Math.max(0, Math.round(minutes)));
}
