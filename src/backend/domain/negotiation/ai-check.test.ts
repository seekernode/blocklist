import assert from "node:assert/strict";
import { describe, it } from "bun:test";

import {
  buildAICheckBody,
  decideAICheck,
  parseAICheck,
  readProbeResult,
  ruleMinutes,
  timeOptions,
} from "./ai-check.js";

const REQUEST = {
  label: "youtube.com",
  listName: "Deep Work",
  listRules: "Lectures are fine for 90 minutes. Otherwise 2 hours max.",
  instructions: "Never more than 95 minutes on video.",
  reason: "Watching the linear algebra lecture for tomorrow's exam",
  localTime: "Tuesday 14:00",
  minutesUsedToday: 10,
  passesToday: 1,
  ceilingMinutes: 180,
};

function answer(allow: number, time: Record<string, number>, denials: Record<string, number> = {}) {
  return JSON.stringify({
    model: "jev",
    answers: {
      decision: { type: "choice", choice: "allow", probabilities: { allow, ...denials } },
      time: { type: "choice", choice: "m_5", probabilities: time },
    },
  });
}

describe("AI check", () => {
  it("asks one decision and one time question, with how the rules combine", () => {
    const body = JSON.parse(buildAICheckBody("jev-latest", REQUEST));
    assert.deepEqual(Object.keys(body.questions), ["decision", "time"]);
    assert.ok(body.questions.decision.criteria.allow);
    assert.ok(body.questions.decision.criteria.deny_rules);
    assert.match(body.state.how_rules_combine, /stricter one wins/);
    // Lengths named in either set of rules become options, marked as such.
    assert.match(body.questions.time.criteria.m_90, /rules name/);
    assert.match(body.questions.time.criteria.m_95, /rules name/);
    assert.equal(body.questions.time.criteria.m_240, undefined);
  });

  it("reads minutes and hours out of rules", () => {
    assert.deepEqual(ruleMinutes("5 mins, then 1 hour, then 300 minutes"), [5, 60, 300]);
  });

  it("offers a widening scale up to the ceiling, ending on the ceiling itself", () => {
    assert.deepEqual(timeOptions(13), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13]);
    assert.equal(timeOptions(45).length, 23);
    const wide = timeOptions(null);
    assert.equal(wide[wide.length - 1], 480);
    assert.ok(timeOptions(180, [95]).includes(95));
  });

  it("allows on a clear yes, for the median of the time distribution", () => {
    const answers = parseAICheck(answer(0.88, { m_10: 0.1, m_20: 0.7, m_30: 0.2 }));
    assert.ok(answers);
    assert.deepEqual(decideAICheck(answers), {
      kind: "allow",
      minutes: 20,
      message: "Allowed for 20 min.",
    });
  });

  it("never grants under two minutes", () => {
    const answers = parseAICheck(answer(0.9, { m_1: 0.8, m_2: 0.2 }));
    assert.ok(answers);
    const decision = decideAICheck(answers);
    assert.ok(decision.kind === "allow" && decision.minutes === 2);
  });

  it("refuses on a clear no with the likeliest reason, and hands off between", () => {
    const no = parseAICheck(answer(0.08, { m_5: 1 }, { deny_rules: 0.8, deny_vague: 0.12 }));
    assert.ok(no);
    assert.deepEqual(decideAICheck(no), {
      kind: "deny",
      message: "That doesn't meet your rules for this list.",
    });
    const maybe = parseAICheck(answer(0.55, { m_5: 1 }, { deny_rules: 0.45 }));
    assert.ok(maybe);
    assert.equal(decideAICheck(maybe).kind, "unsure");
  });

  it("refuses anything that isn't a decision answer", () => {
    assert.equal(parseAICheck('{"choices":[]}'), null);
    assert.equal(parseAICheck("not json"), null);
    assert.equal(parseAICheck(JSON.stringify({ answers: { decision: { choice: "allow" } } })), null);
  });

  it("reads a probe answer", () => {
    assert.equal(
      readProbeResult(JSON.stringify({ model: "jev-1.13.0", answers: { test: { noul: 0.981 } } })),
      "yes 0.98 (jev-1.13.0)",
    );
  });
});
