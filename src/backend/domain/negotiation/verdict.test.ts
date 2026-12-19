import assert from "node:assert/strict";
import { describe, it } from "bun:test";

import { parseVerdict } from "./verdict.js";

describe("parseVerdict", () => {
  it("reads a bare object", () => {
    assert.deepEqual(
      parseVerdict('{"decision":"allow","minutes":30,"message":"Go.","targets":["slack.com"]}'),
      {
        decision: "allow",
        minutes: 30,
        message: "Go.",
        targets: ["slack.com"],
        wholeList: false,
      },
    );
  });

  it("reads wholeList only when it is exactly true", () => {
    assert.equal(parseVerdict('{"decision":"allow","minutes":60,"message":"ok","wholeList":true}')?.wholeList, true);
    assert.equal(parseVerdict('{"decision":"allow","minutes":60,"message":"ok","wholeList":"yes"}')?.wholeList, false);
  });

  it("reads an object wrapped in prose and a code fence", () => {
    const raw = 'Sure!\n```json\n{"decision": "DENY", "minutes": 0, "message": "Not now."}\n```';
    assert.equal(parseVerdict(raw)?.decision, "deny");
  });

  it("rounds and clamps minutes rather than refusing them", () => {
    assert.equal(
      parseVerdict('{"decision":"allow","minutes":9999.6,"message":"ok"}')?.minutes,
      1440,
    );
    assert.equal(parseVerdict('{"decision":"allow","minutes":"45","message":"ok"}')?.minutes, 45);
  });

  it("is null when a field is missing", () => {
    assert.equal(parseVerdict('{"decision":"allow","message":"no minutes"}'), null);
    assert.equal(parseVerdict("I would allow this."), null);
  });
});
