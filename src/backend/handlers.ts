/**
 * Channels answered in the UI layer rather than by Rust: the assistant, the AI
 * provider settings and the break negotiator. They call models over the
 * network and change things only through Rust channels, so they hold no
 * background state of their own beyond the assistant's conversation.
 */
import type { Handler } from "../bridge/types";
import { agentHandlers } from "./handlers/agent";
import { aiHandlers } from "./handlers/ai";
import { negotiateBreak } from "./service/breaks/break-negotiation-service";

function reasonOf(rawArgs: unknown): string {
  if (typeof rawArgs !== "object" || rawArgs === null || typeof (rawArgs as { reason?: unknown }).reason !== "string") {
    throw new Error("Malformed request.");
  }
  return (rawArgs as { reason: string }).reason;
}

const HANDLERS: Record<string, Handler> = {
  "agent:getConversation": () => agentHandlers.getConversation(),
  "agent:send": (args) => agentHandlers.send(args),
  "agent:stop": () => agentHandlers.stop(),
  "agent:copy": (args) => agentHandlers.copy(args),
  "agent:reset": () => agentHandlers.reset(),
  "ai:getSettings": () => aiHandlers.getSettings(),
  "ai:saveProvider": (args) => aiHandlers.saveProvider(args),
  "ai:deleteProvider": (args) => aiHandlers.deleteProvider(args),
  "ai:setModel": (args) => aiHandlers.setModel(args),
  "ai:setAICheck": (args) => aiHandlers.setAICheck(args),
  "ai:listModels": (args) => aiHandlers.listModels(args),
  "ai:testProvider": (args) => aiHandlers.testProvider(args),
  "ai:checkClaudeCode": (args) => aiHandlers.checkClaudeCode(args),
  "breaks:negotiate": (args) => negotiateBreak(reasonOf(args)),
};

/** The UI-side handler for a channel, or null when Rust answers it. */
export function localHandler(channel: string): Handler | null {
  return HANDLERS[channel] ?? null;
}
