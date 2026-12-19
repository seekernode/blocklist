/**
 * Answers Rust's `outside:call`: an agent outside the app (the CLI, the MCP
 * server) asking for the tool catalogue or running a tool through the agent
 * route. It gets the assistant's own catalogue and runner, as the `outside`
 * caller, so there is nothing per-surface to keep in step.
 */

import { listen } from "@tauri-apps/api/event";

import { outsideCatalogue } from "../../domain/agent/agent-tools";
import { logger } from "../../log";
import { rust } from "../../rust";
import { runAgentTool } from "./agent-tool-runner";

export interface OutsideCall {
  op: string;
  name?: string;
  input?: unknown;
}

type Runner = typeof runAgentTool;

export async function answerOutside(call: OutsideCall, run: Runner = runAgentTool): Promise<unknown> {
  switch (call.op) {
    case "tools":
      return { tools: outsideCatalogue() };
    case "call": {
      const outcome = await run(call.name ?? "", call.input, "outside");
      return { status: outcome.status, summary: outcome.summary, output: outcome.output };
    }
    default:
      throw new Error(`Unknown request: ${call.op}`);
  }
}

async function handle(id: number, call: OutsideCall): Promise<void> {
  let reply: Record<string, unknown>;
  try {
    reply = { id, result: await answerOutside(call) };
  } catch (error) {
    reply = { id, error: error instanceof Error ? error.message : String(error) };
  }
  if (call.op === "call") logger.info("agent", `Outside agent ran ${call.name ?? "?"}`);
  await rust("outside:answer", reply).catch((error: unknown) =>
    logger.warn("agent", `Could not answer an outside agent: ${String(error)}`),
  );
}

/** Call once, in the main window: Rust sends outside calls there. */
export function listenForOutsideCalls(): void {
  void listen<OutsideCall & { id: number }>("outside:call", (event) => {
    const { id, ...call } = event.payload;
    void handle(id, call);
  });
}
