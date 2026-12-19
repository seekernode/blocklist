/**
 * The assistant screen's channels. The conversation lives in this window;
 * every change is also broadcast as `agent:updated`.
 */

import type { Conversation } from "../domain/agent/transcript";
import {
  getConversation,
  resetConversation,
  sendMessage,
  stopTurn,
} from "../service/agent/agent-session";

function textOf(rawArgs: unknown): string {
  const text =
    typeof rawArgs === "object" && rawArgs !== null && "text" in rawArgs
      ? (rawArgs as { text: unknown }).text
      : undefined;
  if (typeof text !== "string") throw new Error("Malformed request.");
  return text;
}

export const agentHandlers = {
  getConversation(): Promise<Conversation> {
    return getConversation();
  },

  send(rawArgs: unknown): Promise<Conversation> {
    return sendMessage(textOf(rawArgs));
  },

  /** Copies a reply. Text only. */
  async copy(rawArgs: unknown): Promise<void> {
    await navigator.clipboard.writeText(textOf(rawArgs));
  },

  stop(): void {
    stopTurn();
  },

  reset(): Promise<Conversation> {
    return resetConversation();
  },
};
