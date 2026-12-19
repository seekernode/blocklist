/** Browser stand-in for Node's `crypto`, for the shared TS domain code. */
export function randomUUID(): string {
  return globalThis.crypto.randomUUID();
}
