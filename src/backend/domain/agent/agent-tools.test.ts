import assert from "node:assert/strict";
import { describe, it } from "bun:test";

import { parseCommand } from "../commands/command-parser.js";
import { AGENT_TOOLS, findAgentTool, toolActivity } from "./agent-tools.js";

function commandFor(name: string, input: Record<string, unknown>) {
  const tool = findAgentTool(name);
  assert.ok(tool?.toCommand, `${name} should build a command`);
  return parseCommand(tool.toCommand(input));
}

describe("agent tools", () => {
  it("have unique names and object parameters", () => {
    const names = AGENT_TOOLS.map((tool) => tool.name);
    assert.equal(new Set(names).size, names.length);
    for (const tool of AGENT_TOOLS) {
      assert.equal(tool.parameters.type, "object", tool.name);
      assert.equal(tool.effect === "command", tool.toCommand !== undefined, tool.name);
    }
  });

  it("build commands the parser accepts", () => {
    assert.deepEqual(commandFor("add_rules", { list: "Focus", rules: [{ kind: "domain", value: "x.com" }] }), {
      ok: true,
      command: { type: "addRules", list: { name: "Focus" }, rules: [{ kind: "domain", value: "x.com" }] },
    });
    assert.deepEqual(commandFor("create_list", { name: "Evenings", mode: "negotiate" }), {
      ok: true,
      command: { type: "createList", name: "Evenings", edits: [{ type: "setMode", mode: "negotiate" }] },
    });
    assert.deepEqual(commandFor("pause_blocking", { minutes: 15 }), {
      ok: true,
      command: { type: "changeSetting", edit: { type: "pauseAll", minutes: 15 } },
    });
    assert.deepEqual(commandFor("set_list_limit", { list: "Focus", limit: "dailyMinutes", value: null }), {
      ok: true,
      command: {
        type: "editList",
        list: { name: "Focus" },
        edits: [{ type: "setLimit", key: "dailyMinutes", value: null }],
      },
    });
  });

  it("only sends the fields that change", () => {
    const result = commandFor("update_list", { list: "Focus", mode: "block" });
    assert.deepEqual(result, {
      ok: true,
      command: { type: "editList", list: { name: "Focus" }, edits: [{ type: "setMode", mode: "block" }] },
    });
  });

  it("leaves bad input to the parser, which says what is wrong", () => {
    const result = commandFor("add_rules", { list: "Focus", rules: [{ kind: "planet", value: "x" }] });
    assert.equal(result.ok, false);
  });

  it("labels unknown tools readably", () => {
    assert.equal(toolActivity("add_rules"), "Adding rules");
    assert.equal(toolActivity("make_coffee"), "make coffee");
  });
});
