/**
 * Calls a channel Rust answers. Goes through `window.blocklist` so the browser
 * mock answers the same calls; never use it for a channel `handlers.ts` owns.
 */
export function rust<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  return window.blocklist.ipc.invoke<T>(channel, ...args);
}
