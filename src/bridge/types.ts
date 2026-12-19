import type { NativeThemeInfo, ThemeSource } from "../ui/ipc";

export type BridgeIpcEvent = { channel?: string; ports: MessagePort[] };
export type BridgeIpcListener = (event: BridgeIpcEvent, ...args: unknown[]) => void;

export interface BridgeIpc {
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, callback: BridgeIpcListener): () => void;
  once(channel: string, callback: BridgeIpcListener): () => void;
  onNotification(channel: string, callback: (params: unknown) => void): () => void;
  isConnected(): boolean;
  waitForReady(): Promise<void>;
  disconnect(): void;
}

export interface BlocklistAPI {
  ipc: BridgeIpc;
  nativeTheme: {
    getInfo(): Promise<NativeThemeInfo>;
    setThemeSource(source: ThemeSource): Promise<boolean>;
    getShouldUseDarkColors(): Promise<boolean>;
    getThemeSource(): Promise<ThemeSource>;
  };
  shell: { beep(): void };
}

/** Answers one IPC channel; arguments arrive as the screen passed them. */
export type Handler = (...args: unknown[]) => unknown | Promise<unknown>;

declare global {
  interface Window {
    blocklist: BlocklistAPI;
  }
}
