import * as React from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/ui/components";

import { errorMessage } from "./blocklist";

export const CLAUDE_CODE_PROVIDER_ID = "claude-code";

export const CLAUDE_CODE_MODELS = [
  { value: "haiku", label: "Claude Haiku", hint: "Fastest" },
  { value: "sonnet", label: "Claude Sonnet", hint: "Balanced" },
  { value: "opus", label: "Claude Opus", hint: "Most capable, slowest" },
];

/** The parts of the app that call a model. */
export type ModelUse = "negotiator" | "assistant";

/** Which model a use points at. `model` only matters for Claude Code. */
export interface ModelRef {
  providerId: string;
  model: string;
}

/**
 * Two protocols, not two flavours of one: `chat` endpoints speak OpenAI chat
 * completions and answer the negotiator and the Assistant; `decisions`
 * endpoints speak Jev's System One at `/systemone` and answer the AI check.
 */
export type ProviderKind = "chat" | "decisions";

export interface AIProviderView {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  /** The key itself never leaves the backend. */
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

export interface ProviderDraft {
  id?: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export type SetModelArgs = { use: ModelUse } & ModelRef;

export const AI_QUERY_KEY = ["ai-providers"] as const;

/**
 * Prefilled starting points for the add-provider form, by kind. OpenRouter
 * appears under both: the same host, saved once per protocol, so each form
 * stays about one API.
 */
export const PROVIDER_PRESETS: Record<
  ProviderKind,
  Array<{ label: string; baseUrl: string; model: string }>
> = {
  chat: [
    { label: "Ollama (local)", baseUrl: "http://localhost:11434/v1", model: "llama3.1:8b" },
    { label: "LM Studio (local)", baseUrl: "http://localhost:1234/v1", model: "local-model" },
    { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
    { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  ],
  decisions: [
    { label: "TypeSafe (Jev)", baseUrl: "https://api.typesafe.ai/v1", model: "jev-latest" },
    { label: "OpenRouter (Jev)", baseUrl: "https://openrouter.ai/api/v1", model: "typesafe/jev-1.13" },
  ],
};

export const PROVIDER_KIND_LABELS: Record<ProviderKind, string> = {
  chat: "Chat provider",
  decisions: "Decision provider",
};

const CLAUDE_KEY_PREFIX = `${CLAUDE_CODE_PROVIDER_ID}:`;

/** One string per choice, for a `Select` value. */
export function modelKey(ref: ModelRef): string {
  return ref.providerId === CLAUDE_CODE_PROVIDER_ID
    ? `${CLAUDE_KEY_PREFIX}${ref.model}`
    : ref.providerId;
}

export function parseModelKey(key: string): ModelRef {
  return key.startsWith(CLAUDE_KEY_PREFIX)
    ? { providerId: CLAUDE_CODE_PROVIDER_ID, model: key.slice(CLAUDE_KEY_PREFIX.length) }
    : { providerId: key, model: "" };
}

export interface ModelOption {
  key: string;
  label: string;
  sublabel?: string;
  /** What a compact picker shows, e.g. “Sonnet” for Claude Sonnet. */
  short?: string;
  /** Where it runs, for the picker's icon. */
  origin: "builtin" | "local" | "remote";
}

function isLocalUrl(baseUrl: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(baseUrl);
}

/** Opens Settings on the AI section, where providers are added and models chosen. */
export function openModelSettings(): void {
  void window.blocklist.ipc.invoke("window:openSettings", "ai");
}

export interface ModelOptionGroup {
  label: string;
  options: ModelOption[];
}

/** Everything a use can pick, grouped by provider. */
export function modelOptionGroups(
  settings: AIProviderSettings | undefined,
  use: ModelUse,
): ModelOptionGroup[] {
  const groups: ModelOptionGroup[] = [];

  const claude: ModelOption[] = CLAUDE_CODE_MODELS.map((entry) => ({
    key: modelKey({ providerId: CLAUDE_CODE_PROVIDER_ID, model: entry.value }),
    label: entry.label,
    sublabel: entry.hint,
    short: entry.label.replace(/^Claude /, ""),
    origin: "builtin",
  }));
  // A full model name typed in before keeps its place in the menu.
  const current = settings?.[use];
  if (
    current?.providerId === CLAUDE_CODE_PROVIDER_ID &&
    !CLAUDE_CODE_MODELS.some((entry) => entry.value === current.model)
  ) {
    claude.push({
      key: modelKey(current),
      label: `Claude Code · ${current.model}`,
      short: current.model,
      origin: "builtin",
    });
  }
  groups.push({ label: "Claude Code", options: claude });

  // Only chat providers can answer the negotiator or the Assistant.
  const providers = (settings?.providers ?? []).filter((provider) => provider.kind === "chat");
  if (providers.length > 0) {
    groups.push({
      label: "Your providers",
      options: providers.map((provider) => ({
        key: provider.id,
        label: provider.name,
        sublabel: provider.model,
        origin: isLocalUrl(provider.baseUrl) ? "local" : "remote",
      })),
    });
  }
  return groups;
}

function ipc() {
  return window.blocklist.ipc;
}

function isSettings(value: unknown): value is AIProviderSettings {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { providers?: unknown }).providers)
  );
}

export function useAIProviders() {
  const queryClient = useQueryClient();

  React.useEffect(() => {
    const apply = (value: unknown) => {
      if (isSettings(value)) queryClient.setQueryData(AI_QUERY_KEY, value);
    };

    const offEvent = ipc().on("ai:updated", (_event, settings) => apply(settings));
    const offNotification = ipc().onNotification("ai:updated", (params) => {
      apply(Array.isArray(params) ? params[0] : params);
    });

    return () => {
      offEvent();
      offNotification();
    };
  }, [queryClient]);

  return useQuery({
    queryKey: AI_QUERY_KEY,
    queryFn: () => ipc().invoke<AIProviderSettings>("ai:getSettings"),
    staleTime: Infinity,
  });
}

export function useAIProviderAction<TArgs = void>(channel: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: TArgs) => ipc().invoke<AIProviderSettings>(channel, args),
    onSuccess: (settings) => {
      queryClient.setQueryData(AI_QUERY_KEY, settings);
    },
    onError: (error: unknown) => {
      toast.error(errorMessage(error));
    },
  });
}

export function testProvider(draft: ProviderDraft) {
  return ipc().invoke<{ ok: boolean; message: string }>("ai:testProvider", draft);
}

export function checkClaudeCode(model: string) {
  return ipc().invoke<{ ok: boolean; message: string }>("ai:checkClaudeCode", { model });
}

export function listModels(draft: ProviderDraft) {
  return ipc().invoke<{ ok: boolean; models: string[]; message: string }>("ai:listModels", draft);
}
