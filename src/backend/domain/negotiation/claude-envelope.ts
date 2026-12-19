/**
 * Reading what `claude -p --output-format json` prints.
 *
 * The CLI prints one JSON envelope on stdout whether or not the call worked. A
 * failure — not logged in, no network, a rate limit — still arrives as an
 * envelope with `is_error: true` and the reason in `result`, and a non-zero
 * exit code. So the envelope is the source of truth, not the exit code.
 *
 * Pure: nothing here runs a process.
 */

export type ClaudeReply = { ok: true; text: string } | { ok: false; message: string };

function parseEnvelope(stdout: string): Record<string, unknown> | null {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start === -1 || end <= start) return null;

  let envelope: unknown;
  try {
    envelope = JSON.parse(stdout.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof envelope !== "object" || envelope === null) return null;
  return envelope as Record<string, unknown>;
}

/**
 * Where a call's time went, as the CLI reports it: `totalMs` is its whole run,
 * `apiMs` the part spent waiting on the model, and `turns` how many model
 * rounds it took. Wall time minus `totalMs` is process startup.
 */
export interface ClaudeTiming {
  totalMs: number | null;
  apiMs: number | null;
  turns: number | null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readClaudeTiming(stdout: string): ClaudeTiming {
  const record = parseEnvelope(stdout);
  return {
    totalMs: numberOrNull(record?.duration_ms),
    apiMs: numberOrNull(record?.duration_api_ms),
    turns: numberOrNull(record?.num_turns),
  };
}

/** Null when there is no envelope at all, e.g. the binary crashed before printing one. */
export function readClaudeEnvelope(stdout: string): ClaudeReply | null {
  const record = parseEnvelope(stdout);
  if (record === null) return null;
  const result = typeof record.result === "string" ? record.result : "";

  if (record.is_error === true) {
    return { ok: false, message: result.trim() || "Claude Code reported an error." };
  }
  // Newer versions return the schema-shaped object here; older ones put JSON text in `result`.
  if (record.structured_output !== undefined && record.structured_output !== null) {
    return { ok: true, text: JSON.stringify(record.structured_output) };
  }
  if (result.length > 0) return { ok: true, text: result };
  return { ok: false, message: "Claude Code answered with nothing." };
}

export function looksLikeLoginError(text: string): boolean {
  const normalized = text.toLowerCase();
  return (
    normalized.includes("not logged in") ||
    normalized.includes("/login") ||
    normalized.includes("invalid api key") ||
    normalized.includes("failed to authenticate") ||
    normalized.includes("oauth session expired") ||
    normalized.includes("oauth token has expired")
  );
}
