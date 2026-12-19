/**
 * The providers the user has connected, and which model each part of the app
 * uses — ScreenControl's `ModelProvider` / `ProviderRegistry`.
 *
 * A provider is a connection, registered once. The negotiator and the
 * assistant each point at one through a `ModelRef`, so they can use different
 * models, and changing one never moves the other.
 *
 * Claude Code — the user's own `claude` CLI and subscription — is built in,
 * and a ref to it carries which Claude model to run. Anything else is a saved endpoint of one of two
 * kinds, which are different protocols rather than variants of one:
 * - `chat`: OpenAI chat completions (text in, text or tool calls out). Answers
 *   the negotiator and the assistant.
 * - `decisions`: the System One protocol Jev speaks at `<base>/systemone`
 *   (typed questions in, probabilities out). Answers the AI check only.
 * OpenRouter serves both, so it is saved once per kind. API keys live beside
 * the registry, not in it (`data/negotiation/provider-store.ts`), so nothing
 * here is secret.
 *
 * Pure: nothing here touches disk or the network.
 */

const randomUUID = () => crypto.randomUUID();

import { isRecord } from "../model/blocklist-model.js";

/** The user's own Claude Code CLI. Built in. */
export const CLAUDE_CODE_PROVIDER_ID = "claude-code";

/** Haiku by default: someone is waiting at the block screen. */
export const DEFAULT_CLAUDE_CODE_MODEL = "haiku";

/** An alias (`haiku`, `sonnet`, `opus`) or a full model name; never anything shell-like. */
export function sanitizeClaudeCodeModel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._\-[\]]{0,63}$/.test(trimmed) ? trimmed : null;
}

export type ProviderKind = "chat" | "decisions";

export const PROVIDER_KINDS: ProviderKind[] = ["chat", "decisions"];

export interface AIProvider {
  id: string;
  name: string;
  kind: ProviderKind;
  /** Base URL up to and including the version segment, e.g. `.../v1`. */
  baseUrl: string;
  model: string;
}

/** The parts of the app that call a model. */
export type ModelUse = "negotiator" | "assistant";

export const MODEL_USES: ModelUse[] = ["negotiator", "assistant"];

/**
 * Which model a use points at. `model` only means something for Claude Code;
 * an endpoint always runs the model it was saved with, so editing the
 * endpoint can never leave a ref pointing at a model it no longer has.
 */
export interface ModelRef {
  providerId: string;
  model: string;
}

export interface ProviderRegistry {
  providers: AIProvider[];
  negotiator: ModelRef;
  assistant: ModelRef;
  /** The decision provider the AI check asks, or null when there is none. */
  aiCheck: string | null;
}

export const DEFAULT_MODELS: Record<ModelUse, ModelRef> = {
  negotiator: { providerId: CLAUDE_CODE_PROVIDER_ID, model: DEFAULT_CLAUDE_CODE_MODEL },
  assistant: { providerId: CLAUDE_CODE_PROVIDER_ID, model: DEFAULT_CLAUDE_CODE_MODEL },
};

export const EMPTY_REGISTRY: ProviderRegistry = {
  providers: [],
  negotiator: DEFAULT_MODELS.negotiator,
  assistant: DEFAULT_MODELS.assistant,
  aiCheck: null,
};

const CLAUDE_ALIASES: Record<string, string> = {
  haiku: "Claude Haiku",
  sonnet: "Claude Sonnet",
  opus: "Claude Opus",
};

/** The ref, cleaned up; null when it points nowhere this use can go. */
export function checkModelRef(
  raw: unknown,
  providers: AIProvider[],
): ModelRef | null {
  if (!isRecord(raw) || typeof raw.providerId !== "string") return null;
  const providerId = raw.providerId;

  if (providerId === CLAUDE_CODE_PROVIDER_ID) {
    return { providerId, model: sanitizeClaudeCodeModel(raw.model) ?? DEFAULT_CLAUDE_CODE_MODEL };
  }
  // Only a chat provider can answer the negotiator or the assistant.
  return providers.some((provider) => provider.id === providerId && provider.kind === "chat")
    ? { providerId, model: "" }
    : null;
}

function isDecisionProvider(providers: AIProvider[], id: unknown): id is string {
  return providers.some((provider) => provider.id === id && provider.kind === "decisions");
}

export function sanitizeRegistry(value: unknown, makeId = randomUUID): ProviderRegistry {
  if (!isRecord(value)) return { ...EMPTY_REGISTRY };

  const providers = Array.isArray(value.providers)
    ? value.providers.flatMap((entry): AIProvider[] => {
        if (!isRecord(entry)) return [];
        const name = typeof entry.name === "string" ? entry.name.trim() : "";
        const baseUrl = typeof entry.baseUrl === "string" ? entry.baseUrl.trim() : "";
        const model = typeof entry.model === "string" ? entry.model.trim() : "";
        if (name.length === 0 || baseUrl.length === 0 || model.length === 0) return [];
        return [
          {
            id: typeof entry.id === "string" && entry.id.length > 0 ? entry.id : makeId(),
            name,
            // Saved before providers had kinds: they were all chat endpoints.
            kind: entry.kind === "decisions" ? "decisions" : "chat",
            baseUrl,
            model,
          },
        ];
      })
    : [];

  // Saved before the split: one `activeProviderId` served both, with Claude
  // Code's model kept alongside. Both uses start from it.
  const legacy = { providerId: value.activeProviderId, model: value.claudeCodeModel };
  const legacyClaudeModel = sanitizeClaudeCodeModel(value.claudeCodeModel);

  return {
    providers,
    negotiator:
      checkModelRef(value.negotiator, providers) ??
      checkModelRef(legacy, providers) ??
      DEFAULT_MODELS.negotiator,
    assistant: checkModelRef(value.assistant, providers) ??
      checkModelRef(legacy, providers) ?? {
        ...DEFAULT_MODELS.assistant,
        model: legacyClaudeModel ?? DEFAULT_CLAUDE_CODE_MODEL,
      },
    aiCheck: isDecisionProvider(providers, value.aiCheck) ? value.aiCheck : null,
  };
}

/** Points the AI check at a decision provider, or nowhere. Throws with a message fit for the user. */
export function assignAICheck(registry: ProviderRegistry, providerId: string | null): ProviderRegistry {
  if (providerId !== null && !isDecisionProvider(registry.providers, providerId)) {
    throw new Error("The AI check needs a decision provider, like Jev.");
  }
  return { ...registry, aiCheck: providerId };
}

/** Points one use at a model. Throws with a message fit for the user. */
export function assignModel(
  registry: ProviderRegistry,
  use: ModelUse,
  ref: { providerId: string; model?: string },
): ProviderRegistry {
  if (
    ref.providerId === CLAUDE_CODE_PROVIDER_ID &&
    ref.model !== undefined &&
    sanitizeClaudeCodeModel(ref.model) === null
  ) {
    throw new Error(`"${ref.model}" isn't a model name Claude Code accepts.`);
  }
  const checked = checkModelRef(ref, registry.providers);
  if (checked === null) throw new Error("That provider no longer exists.");
  return { ...registry, [use]: checked };
}

/** How a model is named to the user: "Claude Haiku", "Ollama · llama3.1:8b". */
export function describeModel(registry: ProviderRegistry, ref: ModelRef): string {
  if (ref.providerId === CLAUDE_CODE_PROVIDER_ID) {
    return CLAUDE_ALIASES[ref.model] ?? `Claude Code · ${ref.model}`;
  }
  const provider = registry.providers.find((entry) => entry.id === ref.providerId);
  return provider ? `${provider.name} · ${provider.model}` : "A removed provider";
}

export function normalizeBaseUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`"${input.trim()}" is not a valid URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("The base URL must start with http:// or https://");
  }
  return trimmed;
}

/** Builds a provider from what the user typed. Throws with a message fit for them. */
export function makeProvider(
  input: { id?: string; name: string; kind: ProviderKind; baseUrl: string; model: string },
  makeId = randomUUID,
): AIProvider {
  const provider: AIProvider = {
    id: input.id && input.id.length > 0 ? input.id : makeId(),
    name: input.name.trim(),
    kind: input.kind,
    baseUrl: normalizeBaseUrl(input.baseUrl),
    model: input.model.trim(),
  };
  if (provider.name.length === 0) throw new Error("Give the provider a name.");
  if (provider.model.length === 0) throw new Error("Name the model to use.");
  return provider;
}

/**
 * Adds or replaces by id. A provider keeps the kind it was saved with. The
 * first decision provider becomes the AI check's, so adding Jev is enough to
 * switch the check on.
 */
export function upsertProvider(registry: ProviderRegistry, provider: AIProvider): ProviderRegistry {
  const existing = registry.providers.find((entry) => entry.id === provider.id);
  const saved = existing ? { ...provider, kind: existing.kind } : provider;
  return {
    ...registry,
    providers: existing
      ? registry.providers.map((entry) => (entry.id === saved.id ? saved : entry))
      : [...registry.providers, saved],
    aiCheck: registry.aiCheck ?? (saved.kind === "decisions" ? saved.id : null),
  };
}

/** Removes by id; anything that used it goes back to its default, or the next decision provider. */
export function removeProvider(registry: ProviderRegistry, id: string): ProviderRegistry {
  const providers = registry.providers.filter((entry) => entry.id !== id);
  return {
    providers,
    negotiator:
      registry.negotiator.providerId === id ? DEFAULT_MODELS.negotiator : registry.negotiator,
    assistant: registry.assistant.providerId === id ? DEFAULT_MODELS.assistant : registry.assistant,
    aiCheck:
      registry.aiCheck === id
        ? (providers.find((entry) => entry.kind === "decisions")?.id ?? null)
        : registry.aiCheck,
  };
}
