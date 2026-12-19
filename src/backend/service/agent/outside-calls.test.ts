import assert from "node:assert/strict";
import { describe, it } from "bun:test";

import { AGENT_TOOLS } from "../../domain/agent/agent-tools";
import { runAgentTool, type RustCall } from "./agent-tool-runner";
import { answerOutside } from "./outside-calls";

/** Records every Rust call and answers like the command layer would. */
function recorder(answers: Record<string, unknown>) {
  const calls: { channel: string; args: unknown[] }[] = [];
  const call = (async (channel: string, ...args: unknown[]) => {
    calls.push({ channel, args });
    return answers[channel];
  }) as RustCall;
  return { calls, call };
}

const APPLIED = { status: "applied", summary: "Added Discord to “Focus”.", listId: "focus" };

describe("tool runner callers", () => {
  it("tells Rust who is calling, so the outside rule can apply", async () => {
    const { calls, call } = recorder({ "commands:execute": APPLIED });
    const input = { list: "Focus", rules: [{ kind: "app", value: "com.hnc.Discord" }] };
    await runAgentTool("add_rules", input, "outside", call);
    await runAgentTool("add_rules", input, undefined, call);
    assert.deepEqual(
      calls.map((c) => [c.channel, c.args[1]]),
      [
        ["commands:execute", "outside"],
        ["commands:execute", "assistant"],
      ],
    );
    assert.deepEqual(calls[0].args[0], { type: "addRules", list: "Focus", rules: input.rules });
  });

  it("reports a refusal as an error with nothing changed", async () => {
    const { call } = recorder({
      "commands:execute": { status: "rejected", reason: "An outside agent can only make blocking stricter." },
    });
    const outcome = await runAgentTool("delete_list", { list: "Focus" }, "outside", call);
    assert.equal(outcome.status, "error");
    assert.match(outcome.output, /^Nothing changed — refused: An outside agent/);
  });

  it("asks for a pass through the block screen's request, as the caller", async () => {
    const { calls, call } = recorder({
      "intervention:requestPass": { decision: "allow", minutes: 20, message: "Enjoy the call." },
    });
    const input = { app: "Discord", reason: "Team standup on Discord at 18:00" };
    const outcome = await runAgentTool("request_pass", input, "outside", call);
    assert.deepEqual(calls, [{ channel: "intervention:requestPass", args: [input, "outside"] }]);
    assert.equal(outcome.status, "success");
    assert.equal(outcome.output, "Granted, 20 min. Enjoy the call.");

    const denied = recorder({
      "intervention:requestPass": { decision: "deny", minutes: 0, message: "This list never gives passes." },
    });
    const refused = await runAgentTool("request_pass", input, "outside", denied.call);
    assert.equal(refused.status, "error");
  });
});

describe("outside calls", () => {
  it("list the assistant's own catalogue", async () => {
    const { tools } = (await answerOutside({ op: "tools" })) as {
      tools: { name: string; inputSchema: { type: string } }[];
    };
    assert.deepEqual(
      tools.map((t) => t.name),
      AGENT_TOOLS.map((t) => t.name),
    );
    assert.ok(tools.every((t) => t.inputSchema.type === "object"));
  });

  it("run a tool through the shared runner as the outside caller", async () => {
    const seen: unknown[][] = [];
    const run = (async (...args: Parameters<typeof runAgentTool>) => {
      seen.push(args);
      return { status: "success" as const, summary: "ok", output: "Done. ok" };
    }) as typeof runAgentTool;
    const result = await answerOutside({ op: "call", name: "read_state", input: {} }, run);
    assert.deepEqual(seen, [["read_state", {}, "outside"]]);
    assert.deepEqual(result, { status: "success", summary: "ok", output: "Done. ok" });
    await assert.rejects(answerOutside({ op: "delete_everything" }, run));
  });
});
