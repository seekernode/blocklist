/**
 * Talks to a running Block List over its agent route. Knows no tools: the app
 * serves its catalogue and runs every call, so the CLI and the MCP server
 * stay thin and never drift from it.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The release build; `BLOCKLIST_ID=dev.krzna.blocklist.dev` reaches the dev build. */
export const RELEASE_ID = "dev.krzna.blocklist";

export interface ToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolResult {
  status: "success" | "error";
  summary: string;
  output: string;
}

export interface Client {
  listTools(): Promise<ToolInfo[]>;
  callTool(name: string, input: Record<string, unknown>): Promise<ToolResult>;
}

interface Access {
  port: number;
  token: string;
}

function readAccess(id: string): Access {
  const file = join(homedir(), "Library", "Application Support", id, "agent-access.json");
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Access;
  } catch {
    throw new Error(`Block List (${id}) has not been started: no ${file}.`);
  }
}

/** Reads the access file on every call, so a relaunched app is picked up. */
export function appClient(id: string = process.env.BLOCKLIST_ID ?? RELEASE_ID): Client {
  async function post(path: string, body: unknown): Promise<unknown> {
    const { port, token } = readAccess(id);
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-block-list-agent-token": token },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error(`Block List (${id}) is not running on port ${port}.`);
    }
    const reply = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) throw new Error(reply.error ?? `Block List answered ${response.status}.`);
    return reply;
  }

  return {
    async listTools() {
      return ((await post("/agent/tools", {})) as { tools: ToolInfo[] }).tools;
    },
    async callTool(name, input) {
      return (await post("/agent/call", { name, input })) as ToolResult;
    },
  };
}
