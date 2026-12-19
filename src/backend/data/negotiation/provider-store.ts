/**
 * The provider registry and its API keys.
 *
 * The registry is plain JSON in `ai-providers.json`, read and written through
 * Rust. API keys live in the macOS Keychain, also through Rust, and never
 * reach the screens: they only learn whether a key exists. What a provider
 * is, which model each use points at, and how the registry changes, lives in
 * `domain/negotiation/model-provider.ts`.
 */

import {
  assignAICheck,
  assignModel,
  CLAUDE_CODE_PROVIDER_ID,
  describeModel,
  makeProvider,
  removeProvider,
  sanitizeRegistry,
  upsertProvider,
  type AIProvider,
  type ModelRef,
  type ModelUse,
  type ProviderKind,
  type ProviderRegistry,
} from "../../domain/negotiation/model-provider";
import { logger } from "../../log";
import { rust } from "../../rust";
import type { DecisionEndpoint } from "./decision-gateway";

export type { AIProvider, ModelRef, ModelUse } from "../../domain/negotiation/model-provider";

/** What the screens are allowed to see. */
export interface AIProviderView extends AIProvider {
  hasKey: boolean;
}

export interface AIProviderSettings {
  providers: AIProviderView[];
  negotiator: ModelRef;
  assistant: ModelRef;
  /** The decision provider the AI check asks, or null. */
  aiCheck: string | null;
  canStoreKeys: boolean;
}

export interface ResolvedProvider extends AIProvider {
  apiKey: string | null;
}

/** A use's model, ready to call, with the name the user knows it by. */
export type ResolvedModel = { label: string } & (
  | { kind: "claude-code"; model: string }
  | { kind: "endpoint"; provider: ResolvedProvider }
);

let registry: ProviderRegistry | null = null;
let keys: Record<string, string> | null = null;

async function loadRegistry(): Promise<ProviderRegistry> {
  if (registry) return registry;
  try {
    registry = sanitizeRegistry(await rust<unknown>("aiStore:read"));
  } catch (error) {
    logger.warn("ai-providers", `Could not read the registry (${String(error)}).`);
    registry = sanitizeRegistry(null);
  }
  return registry;
}

async function saveRegistry(next: ProviderRegistry): Promise<void> {
  registry = next;
  await rust("aiStore:write", next);
}

async function loadKeys(): Promise<Record<string, string>> {
  if (keys) return keys;
  try {
    const stored = await rust<unknown>("secrets:read");
    keys =
      typeof stored === "object" && stored !== null
        ? Object.fromEntries(
            Object.entries(stored).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : {};
  } catch (error) {
    logger.warn("ai-providers", `Could not read stored keys (${String(error)}).`);
    keys = {};
  }
  return keys;
}

async function saveKeys(next: Record<string, string>): Promise<void> {
  await rust("secrets:write", next);
  keys = next;
}

export async function getProviderSettings(): Promise<AIProviderSettings> {
  const current = await loadRegistry();
  const stored = await loadKeys();
  return {
    providers: current.providers.map((provider) => ({
      ...provider,
      hasKey: typeof stored[provider.id] === "string" && stored[provider.id].length > 0,
    })),
    negotiator: current.negotiator,
    assistant: current.assistant,
    aiCheck: current.aiCheck,
    canStoreKeys: true,
  };
}

/** Lets a connection test reuse an already-stored key. */
export async function getProviderKey(id: string): Promise<string | null> {
  return (await loadKeys())[id] ?? null;
}

/** The model a use points at right now, with any key it needs. */
export async function getModelFor(use: ModelUse): Promise<ResolvedModel> {
  const current = await loadRegistry();
  const ref = current[use];
  const label = describeModel(current, ref);

  if (ref.providerId === CLAUDE_CODE_PROVIDER_ID) {
    return { kind: "claude-code", model: ref.model, label };
  }
  const provider = current.providers.find((entry) => entry.id === ref.providerId);
  if (!provider) {
    const fallback = sanitizeRegistry(null)[use];
    return { kind: "claude-code", model: fallback.model, label: describeModel(current, fallback) };
  }
  return {
    kind: "endpoint",
    provider: { ...provider, apiKey: (await loadKeys())[provider.id] ?? null },
    label,
  };
}

/** The AI check's decision model, ready to call; null when none is chosen. */
export async function getDecisionModel(): Promise<DecisionEndpoint | null> {
  const current = await loadRegistry();
  const provider = current.providers.find(
    (entry) => entry.id === current.aiCheck && entry.kind === "decisions",
  );
  if (!provider) return null;
  return {
    name: provider.name,
    baseUrl: provider.baseUrl,
    model: provider.model,
    apiKey: (await loadKeys())[provider.id] ?? null,
  };
}

export async function setAICheck(providerId: string | null): Promise<AIProviderSettings> {
  await saveRegistry(assignAICheck(await loadRegistry(), providerId));
  return getProviderSettings();
}

export async function setModel(
  use: ModelUse,
  ref: { providerId: string; model?: string },
): Promise<AIProviderSettings> {
  await saveRegistry(assignModel(await loadRegistry(), use, ref));
  return getProviderSettings();
}

export interface SaveProviderInput {
  id?: string;
  name: string;
  /** Fixed when the provider is first saved; ignored when editing. */
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  /** Omit to leave an existing key untouched; empty string clears it. */
  apiKey?: string;
}

export async function saveProvider(input: SaveProviderInput): Promise<AIProviderSettings> {
  const provider = makeProvider(input);
  await saveRegistry(upsertProvider(await loadRegistry(), provider));

  if (input.apiKey !== undefined) {
    const stored = { ...(await loadKeys()) };
    const trimmed = input.apiKey.trim();
    if (trimmed.length === 0) delete stored[provider.id];
    else stored[provider.id] = trimmed;
    await saveKeys(stored);
  }
  return getProviderSettings();
}

export async function deleteProvider(id: string): Promise<AIProviderSettings> {
  await saveRegistry(removeProvider(await loadRegistry(), id));
  const stored = { ...(await loadKeys()) };
  if (stored[id] !== undefined) {
    delete stored[id];
    await saveKeys(stored);
  }
  return getProviderSettings();
}
