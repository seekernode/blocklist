/**
 * Runs one negotiation: builds the two messages, asks whichever model is
 * active, and reads the reply — ScreenControl's `Negotiator`.
 *
 * It only ever proposes. A model that cannot be reached or understood comes
 * back as a null verdict with a sentence saying why; the pure gate
 * (`domain/negotiation/negotiation-gate.ts`) turns that into the fallback pass
 * and clamps every real verdict, so the model can be shaped but never talked
 * past a limit. This never throws at the block screen.
 */

import { logger } from "../../log";

import { claudeCodeGateway } from "../../data/negotiation/claude-code-gateway";
import { GatewayUnavailable, type ModelGateway } from "../../data/negotiation/model-gateway";
import { openAICompatibleGateway } from "../../data/negotiation/openai-compatible-gateway";
import { getModelFor } from "../../data/negotiation/provider-store";
import {
  buildSystemPrompt,
  buildUserPrompt,
  type NegotiationRequest,
} from "../../domain/negotiation/negotiation-prompt";
import { parseVerdict, type Verdict } from "../../domain/negotiation/verdict";

export interface NegotiationReply {
  /** Null when there is no usable verdict. */
  verdict: Verdict | null;
  /** Why there is no verdict, in a sentence for the user. Empty when there is one. */
  problem: string;
}

/** The negotiator's own model, whatever the assistant is using. */
async function activeGateway(): Promise<ModelGateway> {
  const active = await getModelFor("negotiator");
  switch (active.kind) {
    case "claude-code":
      return claudeCodeGateway(active.model);
    case "endpoint":
      return openAICompatibleGateway(active.provider);
  }
}

export async function negotiate(request: NegotiationRequest): Promise<NegotiationReply> {
  return askNegotiator(buildSystemPrompt(request), buildUserPrompt(request));
}

/**
 * One verdict from the negotiator's model, for any prompt that asks for the
 * verdict format — site and app passes, and breaks.
 */
export async function askNegotiator(system: string, user: string): Promise<NegotiationReply> {
  const gateway = await activeGateway();

  let reply: string;
  try {
    reply = await gateway.complete(system, user);
  } catch (error) {
    if (error instanceof GatewayUnavailable) {
      logger.warn("negotiator", `${error.message} (${error.state})`);
      return { verdict: null, problem: error.message };
    }
    // The request went through but the reply could not be used.
    logger.warn("negotiator", `Negotiation via ${gateway.name} failed: ${String(error)}`);
    return {
      verdict: null,
      problem: `${gateway.name} didn't answer in a form Block List could read.`,
    };
  }

  const verdict = parseVerdict(reply);
  if (verdict === null) {
    logger.warn(
      "negotiator",
      `${gateway.name} returned an unusable verdict: ${reply.slice(0, 200)}`,
    );
    return {
      verdict: null,
      problem: `${gateway.name} didn't answer in a form Block List could read.`,
    };
  }
  return { verdict, problem: "" };
}
