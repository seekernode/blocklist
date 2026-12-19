/**
 * In-window pub/sub for backend notifications. The Tauri bridge feeds it from
 * Tauri events; the mock backend and the TS handlers publish to it directly.
 */
type Listener = (payload: unknown) => void;

const listeners = new Map<string, Set<Listener>>();

export function subscribe(channel: string, listener: Listener): () => void {
  let set = listeners.get(channel);
  if (!set) {
    set = new Set();
    listeners.set(channel, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

export function publish(channel: string, payload: unknown): void {
  for (const listener of [...(listeners.get(channel) ?? [])]) {
    try {
      listener(payload);
    } catch (error) {
      console.error(`[bridge] listener for ${channel} threw`, error);
    }
  }
}
