/**
 * Which model the in-app agent talks to: whatever the assistant's own model
 * ref points at, independent of the negotiator's.
 *
 * - an OpenAI-compatible endpoint runs through the AI SDK's own provider, with
 *   native function calling, over the app's HTTP fetch;
 * - Claude Code runs through `claude-code-model.ts`.
 */

import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

import { httpFetch } from "../http";
import { getModelFor } from "../negotiation/provider-store";
import { claudeCodeModel } from "./claude-code-model";

export type AgentModel =
  | { ok: true; model: LanguageModel; name: string }
  | { ok: false; reason: string };

export async function resolveAgentModel(): Promise<AgentModel> {
  const chosen = await getModelFor("assistant");
  switch (chosen.kind) {
    case "claude-code":
      return { ok: true, model: claudeCodeModel(chosen.model), name: chosen.label };
    case "endpoint": {
      const { provider } = chosen;
      const endpoint = createOpenAICompatible({
        name: provider.name,
        baseURL: provider.baseUrl,
        fetch: httpFetch,
        ...(provider.apiKey ? { apiKey: provider.apiKey } : {}),
      });
      return { ok: true, model: endpoint.chatModel(provider.model), name: chosen.label };
    }
  }
}
