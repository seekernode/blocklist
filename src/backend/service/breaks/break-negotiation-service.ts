/**
 * Getting out of a break by asking the negotiator.
 * Rust owns the break clock: it supplies the facts and applies the outcome,
 * refusing if the break in hand changed while the model thought.
 */

import {
  buildBreakSystemPrompt,
  buildBreakUserPrompt,
  MIN_BREAK_REASON_LENGTH,
  resolveBreakVerdict,
  type BreakNegotiationRequest,
} from "../../domain/breaks/break-negotiation";
import { logger } from "../../log";
import { rust } from "../../rust";
import { askNegotiator } from "../negotiation/negotiator";

export interface BreakActionResult {
  ok: boolean;
  message: string;
}

const NO_LONGER_PENDING = "That break is no longer pending.";

export async function negotiateBreak(reason: string): Promise<BreakActionResult> {
  const facts = await rust<Omit<BreakNegotiationRequest, "reason" | "now"> | null>(
    "breaks:negotiationInput",
  );
  if (facts === null) return { ok: false, message: "There's no break to get out of." };
  if (reason.trim().length < MIN_BREAK_REASON_LENGTH) {
    return {
      ok: false,
      message: `Say a little more — at least ${MIN_BREAK_REASON_LENGTH} characters.`,
    };
  }

  const request: BreakNegotiationRequest = { ...facts, reason, now: new Date() };
  const reply = await askNegotiator(buildBreakSystemPrompt(request), buildBreakUserPrompt(request));
  const outcome = resolveBreakVerdict(reply.verdict, reply.problem);
  logger.info("breaks", `Negotiated the ${facts.kind} break: ${outcome.action}`);
  if (outcome.action === "deny") return { ok: false, message: outcome.message };

  try {
    await rust("breaks:applyNegotiated", {
      kind: facts.kind,
      action: outcome.action,
      minutes: outcome.action === "postpone" ? outcome.minutes : 0,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message: message === NO_LONGER_PENDING ? outcome.message : message };
  }
  return { ok: true, message: outcome.message };
}
