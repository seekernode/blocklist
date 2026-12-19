import assert from "node:assert/strict";
import { describe, it } from "bun:test";

import { describeRequestFailure, HttpStatusError } from "./request-failure";

function fetchFailed(code: string): TypeError {
  const cause = Object.assign(new Error(`connect ${code}`), { code });
  return Object.assign(new TypeError("fetch failed"), { cause });
}

describe("describeRequestFailure", () => {
  it("names a refused connection instead of 'fetch failed'", () => {
    assert.deepEqual(describeRequestFailure(fetchFailed("ECONNREFUSED"), "api.example.dev"), {
      code: "ECONNREFUSED",
      reason: "api.example.dev refused the connection",
    });
  });

  it("names an unknown host", () => {
    assert.equal(
      describeRequestFailure(fetchFailed("ENOTFOUND"), "x.dev")?.reason,
      "x.dev couldn't be found (DNS)",
    );
  });

  it("names a rejected certificate", () => {
    assert.match(
      describeRequestFailure(fetchFailed("CERT_HAS_EXPIRED"), "x.dev")?.reason ?? "",
      /certificate/,
    );
  });

  it("names a timeout", () => {
    const timeout = Object.assign(new Error("The operation was aborted due to timeout"), {
      name: "TimeoutError",
    });
    assert.equal(describeRequestFailure(timeout, "x.dev")?.code, "timeout");
  });

  it("names an HTTP error without the body", () => {
    const failure = describeRequestFailure(
      new HttpStatusError(502, "Bad Gateway", "<html>…"),
      "x.dev",
    );
    assert.equal(failure?.reason, "x.dev answered with an error (502 Bad Gateway)");
  });

  it("leaves errors that aren't failed requests alone", () => {
    assert.equal(
      describeRequestFailure(new Error("replied with something that isn't JSON"), "x.dev"),
      null,
    );
  });
});
