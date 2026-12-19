import assert from "node:assert/strict";
import { describe, it } from "bun:test";

import { updateAssistant, upsertTool, type AssistantItem, type TranscriptItem } from "./transcript.js";

const assistant: AssistantItem = {
  id: "a",
  role: "assistant",
  text: "",
  tools: [],
  status: "thinking",
  error: null,
  model: "Claude Haiku",
};

describe("transcript", () => {
  it("moves one tool row from running to success instead of adding another", () => {
    const running = upsertTool(assistant, {
      id: "t1",
      name: "add_rules",
      title: "Adding rules",
      status: "running",
      summary: "",
    });
    const done = upsertTool(running, { ...running.tools[0], status: "success", summary: "Added x.com" });
    assert.equal(done.tools.length, 1);
    assert.equal(done.tools[0].status, "success");
  });

  it("only updates the matching assistant item", () => {
    const items: TranscriptItem[] = [{ id: "u", role: "user", text: "hi" }, assistant];
    const next = updateAssistant(items, "a", (item) => ({ ...item, text: "Done.", status: "done" }));
    assert.deepEqual(next[0], items[0]);
    assert.equal(next[1].role === "assistant" && next[1].text, "Done.");
  });
});
