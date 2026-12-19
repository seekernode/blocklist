/**
 * One change to an app-wide setting.
 *
 * The settings screens and the in-app agent both express changes as these
 * values and hand them to the one writer (`data/config/settings-writer.ts`), so
 * a clamp or a derived field can only exist in one place: the branch of
 * `settings-reducer.ts` that writes the field. AI providers and their keys are
 * deliberately not here — they are machinery, and a key must never pass
 * through anything an agent can read.
 *
 * Pure: nothing here touches disk or the network.
 */

import type { InterventionMode, ListLimits } from "../model/blocklist-model.js";
import type { ScheduleWindow } from "../schedule/schedule.js";

export type SettingEdit =
  // Blocking
  | { type: "setBlocking"; enabled: boolean }
  | { type: "setSystemProxy"; enabled: boolean }
  | { type: "pauseAll"; minutes: number; reason?: string }
  | { type: "resumeBlocking" }
  | { type: "setAlwaysBlockedWindows"; windows: ScheduleWindow[] }
  // Defaults every list inherits unless it sets its own
  | { type: "setDefaultMode"; mode: InterventionMode }
  | { type: "setDefaultLimit"; key: keyof ListLimits; value: number }
  // Negotiation
  | { type: "setHouseRules"; text: string }
  /** Minutes of warning before a scheduled list starts; 0 turns it off. */
  | { type: "setHeadsUpMinutes"; minutes: number }
  | { type: "setExtraInstructions"; text: string }
  // Block screen
  | { type: "setBlockPage"; title?: string; message?: string };

export type SettingEditType = SettingEdit["type"];

/** Edits that land in the config file. Pausing and resuming write passes instead. */
export type ConfigSettingEdit = Exclude<
  SettingEdit,
  { type: "pauseAll" } | { type: "resumeBlocking" }
>;

export function isConfigEdit(edit: SettingEdit): edit is ConfigSettingEdit {
  return edit.type !== "pauseAll" && edit.type !== "resumeBlocking";
}

/** The longest a pause may run. Anything longer is a list setting, not a pause. */
export const MAX_PAUSE_MINUTES = 720;
