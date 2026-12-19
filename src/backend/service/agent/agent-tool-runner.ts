/**
 * Runs one agent tool call against the real app.
 *
 * Changes go through the command layer as the `agent`, exactly like the
 * screens go through it as the `user`: same parser, validator, executor,
 * broadcast, and action log. What comes back is written for the model (the
 * `output` it reads) and for the transcript (the one-line `summary`).
 *
 * The one runner for every surface: the in-app assistant calls it as the
 * `assistant`, the agent route (`outside-calls.ts`) as `outside`, and the
 * caller travels with each Rust call so the core applies the outside rule.
 */

import { asInput, findAgentTool } from "../../domain/agent/agent-tools";
import type { ToolStatus } from "../../domain/agent/transcript";
import type { CommandResult } from "../../domain/commands/command-result";
import { rust } from "../../rust";

interface InstalledApp {
  bundleId: string;
  name: string;
}

const MAX_APP_MATCHES = 20;

export type Caller = "assistant" | "outside";

/** `rust`, or a stand-in in tests. */
export type RustCall = <T>(channel: string, ...args: unknown[]) => Promise<T>;

interface PassOutcome {
  decision: string;
  minutes: number;
  message: string;
}

export interface ToolOutcome {
  status: Exclude<ToolStatus, "running">;
  summary: string;
  output: string;
}

async function findApps(query: string, call: RustCall): Promise<ToolOutcome> {
  const needle = query.trim().toLowerCase();
  const matches = (await call<InstalledApp[]>("blocklist:listApps"))
    .filter(
      (app) =>
        needle.length === 0 ||
        app.name.toLowerCase().includes(needle) ||
        app.bundleId.toLowerCase().includes(needle),
    )
    .slice(0, MAX_APP_MATCHES);

  if (matches.length === 0) {
    return {
      status: "success",
      summary: `No installed app matches “${query}”`,
      output: `No installed app matches "${query}".`,
    };
  }
  return {
    status: "success",
    summary: `${matches.length} match${matches.length === 1 ? "" : "es"} for “${query}”`,
    output: matches.map((app) => `${app.name} — ${app.bundleId}`).join("\n"),
  };
}

export async function runAgentTool(
  name: string,
  rawInput: unknown,
  caller: Caller = "assistant",
  call: RustCall = rust,
): Promise<ToolOutcome> {
  const tool = findAgentTool(name);
  if (!tool) {
    return {
      status: "error",
      summary: `No tool called ${name}`,
      output: `There is no tool called "${name}".`,
    };
  }
  const input = asInput(rawInput);

  try {
    switch (tool.effect) {
      case "readState": {
        const { prompt } = await call<{ prompt: string }>("commands:state");
        return { status: "success", summary: "Read your lists and settings", output: prompt };
      }
      case "findApps":
        return await findApps(typeof input.query === "string" ? input.query : "", call);
      case "requestPass": {
        const pass = await call<PassOutcome>("intervention:requestPass", input, caller);
        return pass.decision === "allow"
          ? { status: "success", summary: pass.message, output: `Granted, ${pass.minutes} min. ${pass.message}` }
          : { status: "error", summary: pass.message, output: `No pass: ${pass.message}` };
      }
      case "command": {
        const result = await call<CommandResult>("commands:execute", tool.toCommand?.(input), caller);
        switch (result.status) {
          case "applied":
            return { status: "success", summary: result.summary, output: `Done. ${result.summary}` };
          case "needsClarification": {
            const options =
              result.candidates.length > 0 ? ` Candidates: ${result.candidates.join(", ")}.` : "";
            return {
              status: "error",
              summary: result.question,
              output: `Nothing changed — this needs an answer from the user: ${result.question}${options}`,
            };
          }
          case "rejected":
            return {
              status: "error",
              summary: result.reason,
              output: `Nothing changed — refused: ${result.reason}`,
            };
        }
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { status: "error", summary: reason, output: `Failed: ${reason}` };
  }
}
