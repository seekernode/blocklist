import assert from "node:assert/strict";
import { describe, it } from "bun:test";

import type { Client, ToolInfo, ToolResult } from "./client";
import { parseInput } from "./input";
import { handleMessage } from "./mcp";

const TOOL: ToolInfo = { name: "read_state", description: "Everything.", inputSchema: { type: "object" } };

function client(result: ToolResult | Error): Client & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    async listTools() {
      if (result instanceof Error) throw result;
      return [TOOL];
    },
    async callTool(name, input) {
      calls.push([name, input]);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

const OK: ToolResult = { status: "success", summary: "s", output: "Done. s" };

describe("MCP server", () => {
  it("serves the app's tools and forwards calls unchanged", async () => {
    const app = client(OK);
    assert.deepEqual(await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, app), {
      jsonrpc: "2.0",
      id: 1,
      result: { tools: [TOOL] },
    });
    const reply = await handleMessage(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "add_rules", arguments: { list: "Focus" } } },
      app,
    );
    assert.deepEqual(app.calls, [["add_rules", { list: "Focus" }]]);
    assert.deepEqual(reply, { jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "Done. s" }], isError: false } });
  });

  it("marks refusals and an unreachable app as tool errors", async () => {
    const refused = await handleMessage(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "delete_list", arguments: {} } },
      client({ status: "error", summary: "no", output: "Nothing changed — refused: no" }),
    );
    assert.equal((refused as { result: { isError: boolean } }).result.isError, true);

    const down = client(new Error("Block List is not running."));
    const call = await handleMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "x" } }, down);
    assert.deepEqual((call as { result: unknown }).result, {
      content: [{ type: "text", text: "Block List is not running." }],
      isError: true,
    });
    const list = await handleMessage({ jsonrpc: "2.0", id: 5, method: "tools/list" }, down);
    assert.equal((list as { error: { message: string } }).error.message, "Block List is not running.");
  });

  it("answers the handshake and ignores notifications", async () => {
    const init = await handleMessage(
      { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-03-26" } },
      client(OK),
    );
    assert.equal((init as { result: { protocolVersion: string } }).result.protocolVersion, "2025-03-26");
    assert.equal(await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, client(OK)), null);
    const unknown = await handleMessage({ jsonrpc: "2.0", id: 6, method: "resources/list" }, client(OK));
    assert.equal((unknown as { error: { code: number } }).error.code, -32601);
  });
});

describe("CLI input", () => {
  it("reads key=value pairs as JSON where they parse", () => {
    assert.deepEqual(parseInput(["app=com.hnc.Discord", "enabled=true", 'rules=[{"kind":"app","value":"Discord"}]']), {
      app: "com.hnc.Discord",
      enabled: true,
      rules: [{ kind: "app", value: "Discord" }],
    });
    assert.deepEqual(parseInput(['{"list":"Focus"}']), { list: "Focus" });
    assert.throws(() => parseInput(["Focus"]));
  });
});
