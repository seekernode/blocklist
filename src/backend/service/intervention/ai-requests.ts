/**
 * Answers Rust's `ai:request`: the AI step of a pass request from the block
 * screen. Rust gathers the inputs and applies the result (core
 * `prepare_request` / `finish_request`); this runs the AI check and the
 * negotiator in between. An answer
 * always goes back, so the block screen never waits on a thrown error.
 */

import { listen } from "@tauri-apps/api/event";

import type { AICheckRequest } from "../../domain/negotiation/ai-check";
import type { NegotiationRequest } from "../../domain/negotiation/negotiation-prompt";
import type { Verdict } from "../../domain/negotiation/verdict";
import { logger } from "../../log";
import { rust } from "../../rust";
import { runAICheck, type AICheckResult } from "../negotiation/ai-check-service";
import { negotiate, type NegotiationReply } from "../negotiation/negotiator";

export interface AiRequest {
  aiCheck: AICheckRequest | null;
  negotiator: Omit<NegotiationRequest, "now"> & { nowMs: number };
}

export type AiAnswer =
  | { kind: "settled"; verdict: Verdict | null; note: string }
  | { kind: "negotiated"; verdict: Verdict | null; problem: string; note: string };

export interface AiServices {
  check(request: AICheckRequest): Promise<AICheckResult>;
  negotiate(request: NegotiationRequest): Promise<NegotiationReply>;
}

const live: AiServices = { check: runAICheck, negotiate };

/** The AI check settles clear cases; anything else goes on to the negotiator. */
export async function answerFor(request: AiRequest, services: AiServices = live): Promise<AiAnswer> {
  let note = "";
  if (request.aiCheck) {
    const check = await services.check(request.aiCheck);
    note = check.note;
    if (check.kind === "settled") return { kind: "settled", verdict: check.verdict, note };
    logger.info(
      "interventions",
      `AI check handed ${request.negotiator.label} to the negotiator: ${check.why}`,
    );
  }
  const { nowMs, ...rest } = request.negotiator;
  const reply = await services.negotiate({ ...rest, now: new Date(nowMs) });
  return { kind: "negotiated", verdict: reply.verdict, problem: reply.problem, note };
}

async function handle(id: number, request: AiRequest): Promise<void> {
  let answer: AiAnswer;
  try {
    answer = await answerFor(request);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn("interventions", `AI step failed: ${reason}`);
    answer = { kind: "negotiated", verdict: null, problem: "The AI couldn't be asked.", note: "" };
  }
  await rust("intervention:aiAnswer", { id, answer }).catch((error: unknown) =>
    logger.warn("interventions", `Could not hand the AI answer back: ${String(error)}`),
  );
}

/** Call once, in the main window: Rust sends AI requests there. */
export function listenForAiRequests(): void {
  void listen<{ id: number; request: AiRequest }>("ai:request", (event) => {
    void handle(event.payload.id, event.payload.request);
  });
}
