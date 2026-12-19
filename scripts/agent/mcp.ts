/**
 * A stdio MCP server whose tools are whatever the running app serves: it
 * lists them from the agent route on every `tools/list` and forwards every
 * `tools/call`. Newline-delimited JSON-RPC, no dependencies.
 */

import { createInterface } from "node:readline";

import type { Client } from "./client";

const PROTOCOL_VERSION = "2025-06-18";

interface Message {
  jsonrpc: "2.0";
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The reply to one message, or null for a notification. */
export async function handleMessage(msg: Message, client: Client): Promise<object | null> {
  if (msg.id === undefined || msg.id === null) return null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code: number, text: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message: text } });

  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion:
          typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "blocklist", version: "0.1.0" },
        instructions:
          "Controls the Block List Mac app. Call read_state first. Changes from here may only make blocking stricter; for the user to get into something blocked, use request_pass, which the list's own rules decide.",
      });
    case "ping":
      return reply({});
    case "tools/list":
      try {
        return reply({ tools: await client.listTools() });
      } catch (error) {
        return fail(-32000, message(error));
      }
    case "tools/call": {
      const name = typeof msg.params?.name === "string" ? msg.params.name : "";
      const args = msg.params?.arguments;
      const input = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
      try {
        const result = await client.callTool(name, input);
        return reply({ content: [{ type: "text", text: result.output }], isError: result.status === "error" });
      } catch (error) {
        return reply({ content: [{ type: "text", text: message(error) }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

export function serve(client: Client): void {
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (line.trim().length === 0) return;
    let msg: Message;
    try {
      msg = JSON.parse(line) as Message;
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
      return;
    }
    void handleMessage(msg, client).then((response) => {
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    });
  });
}
