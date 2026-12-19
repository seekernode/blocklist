import assert from "node:assert/strict";
import { describe, it } from "bun:test";

import { DEFAULT_POLICY } from "../model/blocklist-model.js";
import { buildSystemPrompt, type NegotiationRequest } from "./negotiation-prompt.js";

function request(overrides: Partial<NegotiationRequest> = {}): NegotiationRequest {
  return {
    label: "Discord",
    listName: "Hook",
    listInstructions: "",
    availableTargets: [],
    reason: "off work for an hour",
    policy: DEFAULT_POLICY,
    maxMinutesPerPass: 0,
    usage: { passes: 0, minutes: 0, listMinutes: 0 },
    remainingMinutes: null,
    now: new Date(0),
    ...overrides,
  };
}

describe("buildSystemPrompt", () => {
  it("offers wholeList when a pass covers one entry", () => {
    const prompt = buildSystemPrompt(request());
    assert.match(prompt, /Set "wholeList" to true/);
    assert.match(prompt, /"wholeList": <true \| false>/);
  });

  it("says every pass opens the whole list when the list is set that way", () => {
    const prompt = buildSystemPrompt(request({ passScope: "list" }));
    assert.match(prompt, /any pass unlocks everything in it/);
    assert.doesNotMatch(prompt, /Set "wholeList" to true/);
  });
});
