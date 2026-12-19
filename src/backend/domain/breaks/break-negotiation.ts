/**
 * Getting out of a break by asking the negotiator, in `negotiate` skip mode.
 *
 * It reuses the negotiator's reply format, so every model that can negotiate
 * a pass can negotiate a break: `decision` allow or deny, `minutes` how long
 * to postpone — 0 meaning skip this break entirely — and `message` for the
 * user. The gate below clamps whatever comes back.
 *
 * Pure: nothing here touches disk or the network.
 */

import type { Verdict } from "../negotiation/verdict.js";
import { BREAK_KIND_WORDS, describeSeconds } from "./break-edit.js";
import type { BreakDay } from "./break-log.js";
import type { BreakKind } from "./break-settings.js";

export const MAX_NEGOTIATED_POSTPONE_MINUTES = 30;
/** When no model can answer, a reason this long earns a short postpone. */
export const FALLBACK_POSTPONE_MINUTES = 5;
export const MIN_BREAK_REASON_LENGTH = 8;

export interface BreakNegotiationRequest {
  kind: BreakKind;
  durationSeconds: number;
  /** Active minutes since the last break of this kind. */
  activeMinutes: number;
  today: BreakDay;
  postponesUsed: number;
  reason: string;
  instructions: string;
  now: Date;
}

export function buildBreakSystemPrompt(request: BreakNegotiationRequest): string {
  const custom = request.instructions.trim();
  return `# Role
You guard the user's screen breaks inside Block List, a Mac app. A break has just come up and the user is asking to put it off. Decide whether to let them, kindly but firmly. Breaks protect their eyes and body, which matters more than most interruptions feel like in the moment.

# How breaks work
- An eye break asks them to look at something about 20 feet away for a short while. A long break asks them to stand up and move for a few minutes.
- You can postpone a break by some minutes, or let them skip it entirely. A postponed break comes back.

# How to decide
- Allow a short postpone for a real, time-bound reason: finishing a sentence or thought, a call about to end, presenting, a deadline in minutes.
- Prefer postponing over skipping. Skip only when a break genuinely can't happen soon (e.g. presenting for the next hour).
- Deny vague reasons ("busy", "later", "no"), and be firmer the more breaks they've already put off today and the longer they've worked without one.
- Keep postpones short: usually 2 to 10 minutes, never more than ${MAX_NEGOTIATED_POSTPONE_MINUTES}.
${custom.length > 0 ? `\n# Additional instructions from the user\n${custom}\n` : ""}
# Reply format
Reply with only a JSON object, no prose:
{"decision": "allow" or "deny", "minutes": how many minutes to postpone, or 0 to skip this break, "message": one or two short sentences to the user}
When you deny, minutes is 0 and the message says why, gently.`;
}

export function buildBreakUserPrompt(request: BreakNegotiationRequest): string {
  const { today } = request;
  return [
    `It is ${request.now.toLocaleString(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" })}.`,
    `Break due: ${BREAK_KIND_WORDS[request.kind]} of ${describeSeconds(request.durationSeconds)}, after ${request.activeMinutes} active minutes.`,
    `Today so far: ${today.taken + today.natural} breaks taken, ${today.postponed} postponed, ${today.skipped} skipped. Already postponed this one ${request.postponesUsed} time(s).`,
    `Their reason: "${request.reason.trim()}"`,
  ].join("\n");
}

export type BreakNegotiationOutcome =
  | { action: "postpone"; minutes: number; message: string }
  | { action: "skip"; message: string }
  | { action: "deny"; message: string };

/** Clamps a verdict, or turns a missing one into the fallback. */
export function resolveBreakVerdict(
  verdict: Verdict | null,
  problem: string,
): BreakNegotiationOutcome {
  if (verdict === null) {
    return {
      action: "postpone",
      minutes: FALLBACK_POSTPONE_MINUTES,
      message: `${problem} Postponed ${FALLBACK_POSTPONE_MINUTES} minutes instead.`.trim(),
    };
  }
  if (verdict.decision === "deny") return { action: "deny", message: verdict.message };
  if (verdict.minutes <= 0) return { action: "skip", message: verdict.message };
  return {
    action: "postpone",
    minutes: Math.min(MAX_NEGOTIATED_POSTPONE_MINUTES, verdict.minutes),
    message: verdict.message,
  };
}
