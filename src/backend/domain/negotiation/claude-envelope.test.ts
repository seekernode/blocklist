import assert from "node:assert/strict";
import { describe, it } from "bun:test";

import { looksLikeLoginError, readClaudeEnvelope, readClaudeTiming } from "./claude-envelope.js";

describe("readClaudeTiming", () => {
  it("reads the CLI's own durations and turn count", () => {
    const stdout = JSON.stringify({
      is_error: false,
      duration_ms: 5200,
      duration_api_ms: 3100,
      num_turns: 2,
    });
    assert.deepEqual(readClaudeTiming(stdout), { totalMs: 5200, apiMs: 3100, turns: 2 });
  });

  it("leaves out whatever is missing", () => {
    assert.deepEqual(readClaudeTiming("not json"), { totalMs: null, apiMs: null, turns: null });
  });
});

describe("readClaudeEnvelope", () => {
  it("returns the structured output as JSON text", () => {
    const stdout = JSON.stringify({
      type: "result",
      is_error: false,
      result: "",
      structured_output: { decision: "allow", minutes: 10, message: "ok" },
    });
    assert.deepEqual(readClaudeEnvelope(stdout), {
      ok: true,
      text: '{"decision":"allow","minutes":10,"message":"ok"}',
    });
  });

  it("falls back to result text from older versions", () => {
    const stdout = JSON.stringify({ is_error: false, result: '{"decision":"deny"}' });
    assert.deepEqual(readClaudeEnvelope(stdout), { ok: true, text: '{"decision":"deny"}' });
  });

  it("surfaces the real error from a failed call", () => {
    const stdout = JSON.stringify({
      is_error: true,
      subtype: "success",
      result: "API Error: Couldn't connect through your proxy",
    });
    assert.deepEqual(readClaudeEnvelope(stdout), {
      ok: false,
      message: "API Error: Couldn't connect through your proxy",
    });
  });

  it("ignores text printed around the envelope", () => {
    const stdout = `Update available\n${JSON.stringify({ is_error: false, result: "hi" })}\n`;
    assert.deepEqual(readClaudeEnvelope(stdout), { ok: true, text: "hi" });
  });

  it("returns null without an envelope", () => {
    assert.equal(readClaudeEnvelope("segmentation fault"), null);
    assert.equal(readClaudeEnvelope("{ not json }"), null);
  });
});

describe("looksLikeLoginError", () => {
  it("spots a signed-out CLI", () => {
    assert.equal(looksLikeLoginError("Not logged in · Please run /login"), true);
    assert.equal(
      looksLikeLoginError(
        "Failed to authenticate: OAuth session expired and could not be refreshed",
      ),
      true,
    );
    assert.equal(looksLikeLoginError("API Error: 529 overloaded"), false);
  });
});
