import assert from "node:assert/strict";
import { describe, it } from "bun:test";

import {
  assignAICheck,
  assignModel,
  CLAUDE_CODE_PROVIDER_ID,
  DEFAULT_MODELS,
  describeModel,
  EMPTY_REGISTRY,
  removeProvider,
  sanitizeRegistry,
  upsertProvider,
  type ProviderRegistry,
} from "./model-provider.js";

const ollama = {
  id: "ollama",
  name: "Ollama",
  kind: "chat" as const,
  baseUrl: "http://localhost:11434/v1",
  model: "llama3",
};

describe("sanitizeRegistry", () => {
  it("starts both uses on Claude Code", () => {
    assert.deepEqual(sanitizeRegistry(undefined), EMPTY_REGISTRY);
    assert.equal(EMPTY_REGISTRY.negotiator.providerId, CLAUDE_CODE_PROVIDER_ID);
  });

  it("moves a negotiator on an unknown provider onto Claude Code", () => {
    const registry = sanitizeRegistry({ negotiator: { providerId: "gone", model: "" } });
    assert.deepEqual(registry.negotiator, DEFAULT_MODELS.negotiator);
  });

  it("carries a pre-split endpoint over to both uses", () => {
    const registry = sanitizeRegistry({
      activeProviderId: "ollama",
      claudeCodeModel: "sonnet",
      providers: [ollama],
    });
    assert.deepEqual(registry.negotiator, { providerId: "ollama", model: "" });
    assert.deepEqual(registry.assistant, { providerId: "ollama", model: "" });
  });

  it("keeps a pre-split Claude Code model for both uses", () => {
    const registry = sanitizeRegistry({
      activeProviderId: "claude-code",
      claudeCodeModel: "sonnet",
    });
    assert.deepEqual(registry.negotiator, { providerId: CLAUDE_CODE_PROVIDER_ID, model: "sonnet" });
    assert.deepEqual(registry.assistant, { providerId: CLAUDE_CODE_PROVIDER_ID, model: "sonnet" });
  });

  it("moves a pre-split assistant on an unknown provider onto Claude Code", () => {
    const registry = sanitizeRegistry({ activeProviderId: "gone", claudeCodeModel: "opus" });
    assert.deepEqual(registry.negotiator, DEFAULT_MODELS.negotiator);
    assert.deepEqual(registry.assistant, { providerId: CLAUDE_CODE_PROVIDER_ID, model: "opus" });
  });

  it("drops a ref to a provider that is gone", () => {
    const registry = sanitizeRegistry({
      negotiator: { providerId: "missing", model: "" },
      assistant: { providerId: "missing", model: "" },
    });
    assert.deepEqual(registry.negotiator, DEFAULT_MODELS.negotiator);
    assert.deepEqual(registry.assistant, DEFAULT_MODELS.assistant);
  });
});

describe("assignModel", () => {
  const registry: ProviderRegistry = { ...EMPTY_REGISTRY, providers: [ollama] };

  it("changes one use without touching the other", () => {
    const next = assignModel(registry, "assistant", { providerId: "ollama" });
    assert.deepEqual(next.assistant, { providerId: "ollama", model: "" });
    assert.deepEqual(next.negotiator, registry.negotiator);
  });

  it("keeps the Claude model it was given", () => {
    const next = assignModel(registry, "negotiator", {
      providerId: CLAUDE_CODE_PROVIDER_ID,
      model: "sonnet",
    });
    assert.deepEqual(next.negotiator, { providerId: CLAUDE_CODE_PROVIDER_ID, model: "sonnet" });
  });

  it("refuses a provider that doesn't exist", () => {
    assert.throws(() => assignModel(registry, "negotiator", { providerId: "nope" }));
  });

  it("refuses a Claude model name that isn't one", () => {
    assert.throws(() =>
      assignModel(registry, "assistant", { providerId: CLAUDE_CODE_PROVIDER_ID, model: "; rm" }),
    );
  });
});

describe("removeProvider", () => {
  it("sends every use of it back to its default", () => {
    const registry: ProviderRegistry = {
      providers: [ollama],
      negotiator: { providerId: "ollama", model: "" },
      assistant: { providerId: "ollama", model: "" },
      aiCheck: null,
    };
    const next = removeProvider(registry, "ollama");
    assert.equal(next.providers.length, 0);
    assert.deepEqual(next.negotiator, DEFAULT_MODELS.negotiator);
    assert.deepEqual(next.assistant, DEFAULT_MODELS.assistant);
  });
});

describe("describeModel", () => {
  const registry: ProviderRegistry = { ...EMPTY_REGISTRY, providers: [ollama] };

  it("names each kind the way the user sees it", () => {
    assert.equal(
      describeModel(registry, { providerId: CLAUDE_CODE_PROVIDER_ID, model: "haiku" }),
      "Claude Haiku",
    );
    assert.equal(describeModel(registry, { providerId: "ollama", model: "" }), "Ollama · llama3");
  });
});

describe("provider kinds", () => {
  const jev = {
    id: "jev",
    name: "TypeSafe (Jev)",
    kind: "decisions" as const,
    baseUrl: "https://api.typesafe.ai/v1",
    model: "jev-latest",
  };

  it("reads providers saved before kinds as chat", () => {
    const registry = sanitizeRegistry({
      providers: [{ id: "a", name: "A", baseUrl: "http://x/v1", model: "m" }],
    });
    assert.equal(registry.providers[0]?.kind, "chat");
  });

  it("makes the first decision provider the AI check's, and never a chat use", () => {
    const registry = upsertProvider({ ...EMPTY_REGISTRY, providers: [ollama] }, jev);
    assert.equal(registry.aiCheck, "jev");
    assert.throws(() => assignModel(registry, "negotiator", { providerId: "jev" }));
    assert.throws(() => assignAICheck(registry, "ollama"));
  });

  it("keeps a provider's kind when it is edited", () => {
    const registry = upsertProvider({ ...EMPTY_REGISTRY, providers: [jev] }, { ...jev, kind: "chat" });
    assert.equal(registry.providers[0]?.kind, "decisions");
  });

  it("moves the AI check to the next decision provider when its own is removed", () => {
    const other = { ...jev, id: "jev-2" };
    const registry = removeProvider({ ...EMPTY_REGISTRY, providers: [jev, other], aiCheck: "jev" }, "jev");
    assert.equal(registry.aiCheck, "jev-2");
  });
});

