import { emit } from "@tauri-apps/api/event";

import { isTauri } from "../ui/utils";
import { publish } from "./events";

/** Sends a backend notification to every window (Tauri) or this one (browser). */
export function notify(channel: string, payload: unknown): void {
  if (isTauri()) void emit(channel, payload);
  else publish(channel, payload);
}
