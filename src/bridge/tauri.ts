import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { localHandler } from "../backend/handlers";
import { publish, subscribe } from "./events";
import { nativeTheme } from "./theme";
import type { BlocklistAPI, BridgeIpc } from "./types";

const forwarded = new Set<string>();

/** Relays a Tauri event into the in-window bus once per channel. */
function forward(channel: string): void {
  if (forwarded.has(channel)) return;
  forwarded.add(channel);
  void listen(channel, (event) => publish(channel, event.payload));
}

/** Backend notifications reach every window: Tauri events for Rust and other windows. */
export function broadcast(channel: string, payload: unknown): void {
  void emit(channel, payload);
}

function errorFrom(error: unknown): Error {
  if (error instanceof Error) return error;
  if (typeof error === "string") return new Error(error);
  if (error && typeof error === "object" && "message" in error) return new Error(String((error as { message: unknown }).message));
  return new Error(JSON.stringify(error));
}

const ipc: BridgeIpc = {
  async invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    const local = localHandler(channel);
    if (local) return (await local(...args)) as T;
    try {
      return await invoke<T>("ipc", { channel, args });
    } catch (error) {
      throw errorFrom(error);
    }
  },
  send(channel, ...args) {
    void ipc.invoke(channel, ...args).catch((error) => console.error(`[bridge] ${channel}`, error));
  },
  on(channel, callback) {
    forward(channel);
    return subscribe(channel, (payload) => callback({ channel, ports: [] }, payload));
  },
  once(channel, callback) {
    forward(channel);
    const off = subscribe(channel, (payload) => {
      off();
      callback({ channel, ports: [] }, payload);
    });
    return off;
  },
  onNotification(channel, callback) {
    forward(channel);
    return subscribe(channel, callback);
  },
  isConnected: () => true,
  waitForReady: async () => {},
  disconnect: () => {},
};

const NO_DRAG = "button, a, input, textarea, select, [role=button], [role=switch], [role=tab], [role=option], [role=separator], .no-drag";

/** Toolbars and `.drag-region` strips move the window, as the title bar would. */
function installWindowDragging(): void {
  document.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || event.detail > 1) return;
    const target = event.target as HTMLElement | null;
    if (!target?.closest(".drag-region, [data-toolbar=top]")) return;
    if (target.closest(NO_DRAG)) return;
    void getCurrentWindow().startDragging();
  });
  document.addEventListener("dblclick", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest(".drag-region, [data-toolbar=top]") || target.closest(NO_DRAG)) return;
    void getCurrentWindow().toggleMaximize();
  });
}

export function createTauriAPI(): BlocklistAPI {
  installWindowDragging();
  return {
    ipc,
    nativeTheme: {
      ...nativeTheme,
      async setThemeSource(source) {
        await nativeTheme.setThemeSource(source);
        await getCurrentWindow().setTheme(source === "system" ? null : source);
        return true;
      },
    },
    shell: { beep: () => {} },
  };
}
