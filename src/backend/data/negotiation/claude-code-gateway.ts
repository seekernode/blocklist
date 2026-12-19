/**
 * The user's own Claude Code, through the `claude` CLI on this Mac.
 *
 * Uses whatever subscription `claude` is already logged in with. Block List
 * never sees a key or token: Rust runs the binary with no tools, no MCP
 * servers, no settings and no saved session, without inherited API-key
 * variables (`claude:run`), and this reads the verdict back through
 * `--json-schema`.
 */

import {
  looksLikeLoginError,
  readClaudeEnvelope,
  readClaudeTiming,
} from "../../domain/negotiation/claude-envelope";
import { MAX_VERDICT_MINUTES } from "../../domain/negotiation/verdict";
import { logger } from "../../log";
import { rust } from "../../rust";
import { GatewayUnavailable, type ModelGateway } from "./model-gateway";

const NAME = "Claude Code";
const NEGOTIATION_TIMEOUT_MS = 90_000;

function notLoggedIn(detail: string): GatewayUnavailable {
  return new GatewayUnavailable(
    `Claude Code isn't signed in (${detail.slice(0, 200)}). Run \`claude\` in Terminal and sign in, then try again.`,
    "not-logged-in",
  );
}
const NOT_INSTALLED =
  "Claude Code isn't installed on this Mac. Install it, then run `claude` in Terminal to sign in.";

const VERDICT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    decision: { type: "string", enum: ["allow", "deny"] },
    minutes: { type: "integer", minimum: 0, maximum: MAX_VERDICT_MINUTES },
    message: { type: "string", maxLength: 280 },
    targets: { type: "array", items: { type: "string" } },
    wholeList: { type: "boolean" },
  },
  required: ["decision", "minutes", "message"],
};

const CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
};

interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * The CLI keeps running to its own timeout after a stop; the turn just stops
 * waiting for it.
 */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(new Error("it was stopped"));
  return new Promise<T>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("it was stopped")), { once: true });
    work.then(resolve, reject);
  });
}

function readReply(result: ProcessResult): string {
  const reply = readClaudeEnvelope(result.stdout);
  if (reply === null) {
    const detail = (result.stderr || result.stdout).trim().slice(0, 300);
    if (looksLikeLoginError(detail)) throw notLoggedIn(detail);
    throw new GatewayUnavailable(
      `${NAME} failed${result.code === null ? "" : ` (exit ${result.code})`}${detail ? `: ${detail}` : "."}`,
      "no-envelope",
    );
  }
  if (!reply.ok) {
    if (looksLikeLoginError(reply.message)) throw notLoggedIn(reply.message);
    throw new GatewayUnavailable(`${NAME} failed: ${reply.message.slice(0, 300)}`, "cli-error");
  }
  return reply.text;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** Splits each call into startup, model time and turns, so slowness has a cause. */
function logTiming(model: string, wallMs: number, stdout: string, promptChars: number) {
  const timing = readClaudeTiming(stdout);
  const parts = [`${model} took ${seconds(wallMs)}`];
  if (timing.apiMs !== null) parts.push(`model ${seconds(timing.apiMs)}`);
  if (timing.totalMs !== null)
    parts.push(`startup ${seconds(Math.max(0, wallMs - timing.totalMs))}`);
  if (timing.turns !== null) parts.push(`${timing.turns} turn(s)`);
  parts.push(`${Math.round(promptChars / 1000)}k chars in`);
  logger.info("claude-code", parts.join(" · "));
}

/** One structured call. Throws `GatewayUnavailable` with the real reason on any failure. */
export async function askClaude(
  model: string,
  system: string,
  user: string,
  schema: object,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string> {
  const startedAt = Date.now();
  let result: ProcessResult;
  try {
    result = await untilAborted(
      rust<ProcessResult>("claude:run", { model, system, user, schema, timeoutMs }),
      signal,
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (reason === NOT_INSTALLED) throw new GatewayUnavailable(NOT_INSTALLED, "missing");
    throw new GatewayUnavailable(`${NAME} could not be run: ${reason}.`, "spawn-failed");
  }
  logTiming(model, Date.now() - startedAt, result.stdout, system.length + user.length);
  return readReply(result);
}

export function claudeCodeGateway(model: string): ModelGateway {
  return {
    name: NAME,
    complete: (system, user) =>
      askClaude(model, system, user, VERDICT_SCHEMA, NEGOTIATION_TIMEOUT_MS),
  };
}

/** Proves the CLI is installed *and* signed in from this app, with one tiny request. */
export async function checkClaudeCode(model: string): Promise<{ ok: boolean; message: string }> {
  const bin = await rust<string | null>("claude:locate").catch(() => null);
  if (!bin) return { ok: false, message: NOT_INSTALLED };

  try {
    await askClaude(
      model,
      "Reply with the JSON object only.",
      'Reply with {"ok": true}.',
      CHECK_SCHEMA,
      60_000,
    );
    logger.info("claude-code", `Check passed (${bin}, ${model}).`);
    return { ok: true, message: "Signed in and answering" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn("claude-code", `Check failed: ${message}`);
    return { ok: false, message };
  }
}
