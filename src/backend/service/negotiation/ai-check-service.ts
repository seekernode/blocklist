/**
 * The AI check's fast path: one decision-model call — ScreenControl's
 * `Negotiator.aiCheck`. Settles a request when the model is clearly sure,
 * and otherwise hands off to the chat negotiator with the reason why: not
 * set up, unreachable or unreadable, or unsure.
 *
 * A settled answer comes back as an ordinary negotiator verdict, so the gate
 * clamps it to the list's limits exactly like one.
 */

import { logger } from "../../log";

import { askDecisionModel } from "../../data/negotiation/decision-gateway";
import { getDecisionModel } from "../../data/negotiation/provider-store";
import {
  buildAICheckBody,
  decideAICheck,
  parseAICheck,
  type AICheckRequest,
} from "../../domain/negotiation/ai-check";
import type { Verdict } from "../../domain/negotiation/verdict";

/**
 * `note` is one sentence for the block screen saying who decided, so a
 * hand-off never looks like the check was ignored.
 */
export type AICheckResult =
  | { kind: "settled"; verdict: Verdict; note: string }
  | { kind: "handOff"; why: string; note: string };

export async function runAICheck(request: AICheckRequest): Promise<AICheckResult> {
  const endpoint = await getDecisionModel();
  if (!endpoint) {
    return {
      kind: "handOff",
      why: "no decision provider is set up",
      note: "No AI check is set up, so the negotiator decided.",
    };
  }

  const started = Date.now();
  let body: string;
  try {
    body = await askDecisionModel(endpoint, (model) => buildAICheckBody(model, request));
  } catch (error) {
    logger.warn("ai-check", String(error instanceof Error ? error.message : error));
    return {
      kind: "handOff",
      why: `${endpoint.name} couldn't be reached`,
      note: `${endpoint.name} couldn't be reached, so the negotiator decided.`,
    };
  }

  const answers = parseAICheck(body);
  if (!answers) {
    logger.warn("ai-check", `${endpoint.name} sent something that isn't a decision: ${body.slice(0, 160)}`);
    return {
      kind: "handOff",
      why: `${endpoint.name}'s answer couldn't be read`,
      note: `${endpoint.name}'s answer couldn't be read, so the negotiator decided.`,
    };
  }

  const decision = decideAICheck(answers);
  logger.info(
    "ai-check",
    `${endpoint.name} answered in ${Date.now() - started} ms: allow ${answers.allow.toFixed(2)}, likeliest refusal ${answers.denyReason ?? "-"}, time ${answers.minutes ?? "-"} min → ${decision.kind}`,
  );

  switch (decision.kind) {
    case "allow":
      return {
        kind: "settled",
        verdict: {
          decision: "allow",
          minutes: decision.minutes,
          message: decision.message,
          targets: [],
          wholeList: false,
        },
        note: `Decided by the AI check (${endpoint.name}).`,
      };
    case "deny":
      return {
        kind: "settled",
        verdict: {
          decision: "deny",
          minutes: 0,
          message: decision.message,
          targets: [],
          wholeList: false,
        },
        note: `Decided by the AI check (${endpoint.name}).`,
      };
    case "unsure":
      return {
        kind: "handOff",
        why: "the check was unsure",
        note: `${endpoint.name} wasn't sure, so the negotiator decided.`,
      };
  }
}
