import assert from "node:assert/strict";
import { describe, it, mock } from "bun:test";

mock.module("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
mock.module("../../log", () => ({ logger: { info() {}, warn() {}, error() {} } }));

const { answerFor } = await import("./ai-requests");

const negotiator = {
  label: "Discord",
  listName: "Hook",
  listInstructions: "",
  availableTargets: [],
  reason: "need to answer my team",
  policy: {} as never,
  maxMinutesPerPass: 30,
  usage: { passes: 0, minutes: 0, listMinutes: 0 },
  remainingMinutes: null,
  nowMs: Date.UTC(2026, 9, 11, 10, 0),
};
const verdict = { decision: "allow" as const, minutes: 10, message: "Go.", targets: [], wholeList: false };
const check = {
  label: "Discord",
  listName: "Hook",
  listRules: "",
  instructions: "",
  reason: "need to answer my team",
  localTime: "Sunday 10:00",
  minutesUsedToday: 0,
  passesToday: 0,
  ceilingMinutes: null,
};

describe("answerFor", () => {
  it("returns a settled AI check without asking the negotiator", async () => {
    let asked = false;
    const answer = await answerFor(
      { aiCheck: check, negotiator },
      {
        check: async () => ({ kind: "settled", verdict, note: "Decided by the AI check (Jev)." }),
        negotiate: async () => ((asked = true), { verdict: null, problem: "" }),
      },
    );
    assert.deepEqual(answer, { kind: "settled", verdict, note: "Decided by the AI check (Jev)." });
    assert.equal(asked, false);
  });

  it("hands an unsure check to the negotiator and keeps the check's note", async () => {
    let seenNow: Date | null = null;
    const answer = await answerFor(
      { aiCheck: check, negotiator },
      {
        check: async () => ({ kind: "handOff", why: "unsure", note: "Jev wasn't sure, so the negotiator decided." }),
        negotiate: async (request) => ((seenNow = request.now), { verdict, problem: "" }),
      },
    );
    assert.deepEqual(answer, {
      kind: "negotiated",
      verdict,
      problem: "",
      note: "Jev wasn't sure, so the negotiator decided.",
    });
    assert.equal(seenNow!.getTime(), negotiator.nowMs);
  });

  it("passes an unavailable negotiator on as a null verdict with its reason", async () => {
    const answer = await answerFor(
      { aiCheck: null, negotiator },
      {
        check: async () => {
          throw new Error("not asked");
        },
        negotiate: async () => ({ verdict: null, problem: "Claude Code isn't signed in." }),
      },
    );
    assert.deepEqual(answer, {
      kind: "negotiated",
      verdict: null,
      problem: "Claude Code isn't signed in.",
      note: "",
    });
  });
});
