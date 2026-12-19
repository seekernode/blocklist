/**
 * Why a request to a model endpoint never produced an answer, in words a person
 * can act on.
 *
 * Node's `fetch` reports every network problem as `TypeError: fetch failed` and
 * hides the real one in `cause` — a refused connection, an unknown host, a bad
 * certificate. Showing "fetch failed" on the block screen told the user nothing,
 * so this digs the cause out.
 *
 * Pure: reads only the error it is given.
 */

/** The endpoint answered, but with an HTTP error. */
export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    readonly statusText: string,
    /** The start of the response body, for the log only. */
    readonly body: string,
  ) {
    super(`HTTP ${status}${statusText ? ` ${statusText}` : ""}`);
    this.name = "HttpStatusError";
  }
}

export interface RequestFailure {
  /** Short machine-readable reason, for the log. */
  code: string;
  /** One clause for the user, e.g. "hermes-api.example.dev refused the connection". */
  reason: string;
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** The innermost error code or name, following `cause` links. */
function rootCode(error: unknown): { code: string; message: string } {
  let current: unknown = error;
  let code = "";
  let message = "";
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    const ownCode = field(current, "code");
    if (typeof ownCode === "string" && ownCode.length > 0) code = ownCode;
    const ownMessage = field(current, "message");
    if (typeof ownMessage === "string" && ownMessage.length > 0) message = ownMessage;
    current = field(current, "cause");
  }
  return { code, message };
}

/** Null when the error is not a failed request — a reply we could not read, say. */
export function describeRequestFailure(error: unknown, host: string): RequestFailure | null {
  if (error instanceof HttpStatusError) {
    return {
      code: `http-${error.status}`,
      reason: `${host} answered with an error (${error.status}${error.statusText ? ` ${error.statusText}` : ""})`,
    };
  }

  const name = field(error, "name");
  if (name === "TimeoutError" || name === "AbortError") {
    return { code: "timeout", reason: `${host} didn't answer in time` };
  }

  const isFetchFailure = error instanceof TypeError && /fetch failed|network/i.test(error.message);
  const { code, message } = rootCode(error);
  if (!isFetchFailure && code.length === 0) return null;

  switch (code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return { code, reason: `${host} couldn't be found (DNS)` };
    case "ECONNREFUSED":
      return { code, reason: `${host} refused the connection` };
    case "ECONNRESET":
    case "UND_ERR_SOCKET":
      return { code, reason: `the connection to ${host} dropped` };
    case "ETIMEDOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
    case "UND_ERR_HEADERS_TIMEOUT":
      return { code, reason: `${host} didn't answer in time` };
    case "ENETUNREACH":
    case "EHOSTUNREACH":
      return { code, reason: `${host} is unreachable from this network` };
  }
  if (/CERT|TLS|SSL|SELF_SIGNED/i.test(code)) {
    return { code, reason: `${host}'s security certificate was rejected` };
  }
  return {
    code: code.length > 0 ? code : "network",
    reason:
      message.length > 0 && message !== "fetch failed"
        ? `${host}: ${message}`
        : `${host} couldn't be reached`,
  };
}

export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}
