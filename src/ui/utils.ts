import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Forwards uncaught errors to the backend log when running inside the app. */
export function initLogging(): void {
  if (!isTauri()) return;
  const send = (level: string, message: string) => {
    void window.blocklist?.ipc.invoke("log:write", { level, message }).catch(() => {});
  };
  window.addEventListener("error", (event) => send("error", `${event.message} (${event.filename}:${event.lineno})`));
  window.addEventListener("unhandledrejection", (event) => send("error", `Unhandled rejection: ${String(event.reason)}`));
}

const PLACEHOLDER_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="3" y="3" width="26" height="26" rx="6" fill="#8e8e93"/><rect x="8" y="9" width="16" height="2.5" rx="1.2" fill="#fff"/></svg>',
)}`;

/**
 * URL of a file's Finder icon. Inside the app the Rust side serves it on the
 * `fileicon` scheme (NSWorkspace iconForFile); in a plain browser a
 * placeholder stands in.
 */
export function getFileIconUrl(path: string, options: { size?: number } = {}): string {
  const size = Math.round((options.size ?? 32) * (window.devicePixelRatio || 2));
  if (!isTauri()) return PLACEHOLDER_ICON;
  return `fileicon://localhost/?path=${encodeURIComponent(path)}&size=${size}`;
}
