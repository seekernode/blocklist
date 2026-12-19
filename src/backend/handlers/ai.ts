/**
 * AI provider handlers
 *
 * Validation and orchestration for the provider registry. API keys travel into
 * these handlers but never back out: every response carries `hasKey` instead.
 */

import { notify } from "../../bridge/notify";
import { checkClaudeCode } from "../data/negotiation/claude-code-gateway";
import { probeDecisionModel } from "../data/negotiation/decision-gateway";
import {
  deleteProvider,
  getProviderKey,
  getProviderSettings,
  saveProvider,
  setAICheck,
  setModel,
  type AIProviderSettings,
  type ModelUse,
} from "../data/negotiation/provider-store";
import {
  DEFAULT_CLAUDE_CODE_MODEL,
  MODEL_USES,
  sanitizeClaudeCodeModel,
} from "../domain/negotiation/model-provider";
import { listProviderModels, testProvider } from "../data/negotiation/openai-compatible-gateway";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Malformed request.");
  return value;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} is required.`);
  }
  return value.trim();
}

async function publish(settings: AIProviderSettings): Promise<AIProviderSettings> {
  notify("ai:updated", settings);
  return settings;
}

export const aiHandlers = {
  async getSettings(): Promise<AIProviderSettings> {
    return getProviderSettings();
  },

  async saveProvider(rawArgs: unknown): Promise<AIProviderSettings> {
    const args = requireRecord(rawArgs);
    return publish(
      await saveProvider({
        id: typeof args.id === "string" ? args.id : undefined,
        name: requireString(args.name, "Name"),
        kind: args.kind === "decisions" ? "decisions" : "chat",
        baseUrl: requireString(args.baseUrl, "Base URL"),
        model: requireString(args.model, "Model"),
        apiKey: typeof args.apiKey === "string" ? args.apiKey : undefined,
      }),
    );
  },

  async deleteProvider(rawArgs: unknown): Promise<AIProviderSettings> {
    const args = requireRecord(rawArgs);
    return publish(await deleteProvider(requireString(args.id, "Provider id")));
  },

  /** Points the negotiator or the assistant at a model; the other is untouched. */
  async setModel(rawArgs: unknown): Promise<AIProviderSettings> {
    const args = requireRecord(rawArgs);
    const use = args.use;
    if (typeof use !== "string" || !MODEL_USES.includes(use as ModelUse)) {
      throw new Error("Say which part of the app the model is for.");
    }
    return publish(
      await setModel(use as ModelUse, {
        providerId: requireString(args.providerId, "Provider id"),
        model: typeof args.model === "string" ? args.model : undefined,
      }),
    );
  },

  /** Points the AI check at a decision provider; null turns it off. */
  async setAICheck(rawArgs: unknown): Promise<AIProviderSettings> {
    const args = requireRecord(rawArgs);
    const providerId =
      typeof args.providerId === "string" && args.providerId.length > 0 ? args.providerId : null;
    return publish(await setAICheck(providerId));
  },

  /** Runs one tiny request through the local `claude`, proving it is signed in from here. */
  async checkClaudeCode(rawArgs: unknown): Promise<{ ok: boolean; message: string }> {
    const model = isRecord(rawArgs) ? sanitizeClaudeCodeModel(rawArgs.model) : null;
    return checkClaudeCode(model ?? DEFAULT_CLAUDE_CODE_MODEL);
  },

  /** Reads the endpoint's model catalogue so the model can be picked, not typed. */
  async listModels(rawArgs: unknown): Promise<{ ok: boolean; models: string[]; message: string }> {
    const args = requireRecord(rawArgs);
    const id = typeof args.id === "string" ? args.id : "";
    const apiKey =
      typeof args.apiKey === "string" && args.apiKey.length > 0
        ? args.apiKey
        : id.length > 0
          ? await getProviderKey(id)
          : null;

    try {
      const models = await listProviderModels({
        id: id.length > 0 ? id : "probe",
        kind: args.kind === "decisions" ? "decisions" : "chat",
        name:
          typeof args.name === "string" && args.name.trim().length > 0
            ? args.name.trim()
            : "That endpoint",
        baseUrl: requireString(args.baseUrl, "Base URL").replace(/\/+$/, ""),
        model: "",
        apiKey,
      });
      return {
        ok: true,
        models,
        message: models.length === 0 ? "The endpoint listed no models." : "",
      };
    } catch (error) {
      return {
        ok: false,
        models: [],
        message: error instanceof Error ? error.message : String(error),
      };
    }
  },

  /** Sends one tiny request so the user can confirm an endpoint answers. */
  async testProvider(rawArgs: unknown): Promise<{ ok: boolean; message: string }> {
    const args = requireRecord(rawArgs);
    const id = typeof args.id === "string" ? args.id : "";
    // A blank key while editing means "keep the stored one", so test with that.
    const apiKey =
      typeof args.apiKey === "string" && args.apiKey.length > 0
        ? args.apiKey
        : id.length > 0
          ? await getProviderKey(id)
          : null;

    try {
      const endpoint = {
        id: id.length > 0 ? id : "test",
        kind: "chat" as const,
        name: requireString(args.name, "Name"),
        baseUrl: requireString(args.baseUrl, "Base URL").replace(/\/+$/, ""),
        model: requireString(args.model, "Model"),
        apiKey,
      };
      // A decision provider speaks System One, not chat: ask it one yes/no question.
      if (args.kind === "decisions") {
        return { ok: true, message: `Answered: ${await probeDecisionModel(endpoint)}` };
      }
      const reply = await testProvider(endpoint);
      return { ok: true, message: `Answered: ${reply}` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
