/**
 * `fetch` for model endpoints. In the app it goes through Tauri's HTTP plugin,
 * which makes the request from Rust: endpoints don't send CORS headers for a
 * webview origin, and local ones (Ollama, LM Studio) are plain http.
 *
 * The plugin rejects with a bare string, so failures are reshaped into what
 * `describeRequestFailure` reads from a browser fetch: the signal's own reason
 * for a timeout or abort, otherwise a `TypeError("fetch failed")` carrying the
 * real message as its cause.
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

import { isTauri } from "../../ui/utils";

export const httpFetch: typeof fetch = async (input, init) => {
  if (!isTauri()) return fetch(input, init);
  try {
    return await tauriFetch(input, init);
  } catch (error) {
    if (init?.signal?.aborted) throw init.signal.reason;
    if (error instanceof Error) throw error;
    throw new TypeError("fetch failed", { cause: new Error(String(error)) });
  }
};
