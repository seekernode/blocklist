/**
 * Any OpenAI-compatible endpoint — a hosted one, or a local model served by
 * Ollama or LM Studio.
 *
 * Third-party gateways cannot be assumed to return plain JSON. Some stream by
 * default, so requests say `stream: false` explicitly *and* a
 * `text/event-stream` body is reassembled from its `delta.content` chunks when
 * one arrives anyway. Content may also be an array of text parts. Never go back
 * to a bare `response.json()` here.
 */

import { GatewayUnavailable, type ModelGateway } from "./model-gateway";
import type { ResolvedProvider } from "./provider-store";
import { httpFetch } from "../http";
import { describeRequestFailure, hostOf, HttpStatusError } from "./request-failure";

const REQUEST_TIMEOUT_MS = 30_000;
const VERDICT_MAX_TOKENS = 500;

function authHeaders(provider: ResolvedProvider): Record<string, string> {
  return provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {};
}

/**
 * The endpoint's model catalogue. Optional in the OpenAI spec, so a failure
 * here is informational rather than fatal — the model can still be typed.
 */
async function fetchModelIds(provider: ResolvedProvider): Promise<string[]> {
  const response = await httpFetch(`${provider.baseUrl}/models`, {
    headers: authHeaders(provider),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new HttpStatusError(response.status, response.statusText, body.slice(0, 160));
  }

  const payload: unknown = await response.json();
  const data = (payload as { data?: unknown }).data;
  const entries = Array.isArray(data) ? data : Array.isArray(payload) ? payload : [];

  const ids = entries.flatMap((entry): string[] => {
    if (typeof entry === "string") return [entry];
    if (typeof entry !== "object" || entry === null) return [];
    const id = (entry as { id?: unknown }).id;
    return typeof id === "string" && id.length > 0 ? [id] : [];
  });

  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

async function postChatCompletion(
  provider: ResolvedProvider,
  messages: Array<{ role: string; content: string }>,
  maxTokens: number,
  useJsonMode: boolean,
): Promise<Response> {
  return httpFetch(`${provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(provider) },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    body: JSON.stringify({
      model: provider.model,
      temperature: 0.2,
      max_tokens: maxTokens,
      // Explicit: some routers stream unless told not to.
      stream: false,
      messages,
      ...(useJsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
  });
}

/** Content is usually a string, but some APIs return an array of parts. */
function pickContent(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return null;

  const text = value
    .map((part) =>
      typeof part === "object" && part !== null ? (part as { text?: unknown }).text : null,
    )
    .filter((part): part is string => typeof part === "string")
    .join("");
  return text.length > 0 ? text : null;
}

/**
 * Reassembles a Server-Sent Events body. Some gateways stream regardless of
 * `stream: false`, and the chunks carry `delta.content` rather than a whole
 * message.
 */
function readEventStream(raw: string): string {
  let text = "";

  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;

    const payload = trimmed.slice("data:".length).trim();
    if (payload.length === 0 || payload === "[DONE]") continue;

    try {
      const chunk: unknown = JSON.parse(payload);
      const choice = (
        chunk as {
          choices?: Array<{ delta?: { content?: unknown }; message?: { content?: unknown } }>;
        }
      ).choices?.[0];
      const piece = pickContent(choice?.delta?.content) ?? pickContent(choice?.message?.content);
      if (piece !== null) text += piece;
    } catch {
      // A partial or malformed chunk is not worth failing the whole reply over.
    }
  }
  return text;
}

async function readCompletionText(
  provider: ResolvedProvider,
  messages: Array<{ role: string; content: string }>,
  maxTokens: number,
): Promise<string> {
  let response = await postChatCompletion(provider, messages, maxTokens, true);

  // A 4xx here usually means the endpoint doesn't know response_format.
  if (!response.ok && response.status >= 400 && response.status < 500) {
    response = await postChatCompletion(provider, messages, maxTokens, false);
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new HttpStatusError(response.status, response.statusText, body.slice(0, 200));
  }

  const raw = await response.text();
  const contentType = response.headers.get("content-type") ?? "";

  if (contentType.includes("text/event-stream") || raw.trimStart().startsWith("data:")) {
    const streamed = readEventStream(raw);
    if (streamed.length === 0) {
      throw new Error(`${provider.name} streamed a reply with no content in it.`);
    }
    return streamed;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error(
      `${provider.name} replied with something that isn't JSON: ${raw.slice(0, 160)}`,
    );
  }

  const choices = (payload as { choices?: Array<{ message?: { content?: unknown } }> }).choices;
  const content = pickContent(choices?.[0]?.message?.content);
  if (content === null) {
    throw new Error(`${provider.name} returned a response with no message content.`);
  }
  return content;
}

/**
 * Rethrows a failed request as `GatewayUnavailable`, saying what actually went
 * wrong. Anything else — a reply that arrived but could not be read — passes
 * through unchanged.
 */
function explainFailure(provider: ResolvedProvider, error: unknown): unknown {
  const failure = describeRequestFailure(error, hostOf(provider.baseUrl));
  if (failure === null) return error;
  const detail = error instanceof HttpStatusError && error.body ? ` — ${error.body}` : "";
  return new GatewayUnavailable(
    `${provider.name} could not be reached: ${failure.reason}.`,
    `${failure.code}${detail}`,
  );
}

async function explained<T>(provider: ResolvedProvider, request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    throw explainFailure(provider, error);
  }
}

/** Reads the endpoint's model catalogue; failures say what went wrong. */
export function listProviderModels(provider: ResolvedProvider): Promise<string[]> {
  return explained(provider, () => fetchModelIds(provider));
}

/** Sends the smallest possible request, so the user can check a provider works. */
export async function testProvider(provider: ResolvedProvider): Promise<string> {
  const content = await explained(provider, () =>
    readCompletionText(
      provider,
      [{ role: "user", content: 'Reply with only this JSON: {"ok":true}' }],
      32,
    ),
  );
  const preview = content.trim().slice(0, 120);
  return preview.length > 0 ? preview : "(empty reply)";
}

export function openAICompatibleGateway(provider: ResolvedProvider): ModelGateway {
  return {
    name: provider.name,
    complete: (system, user) =>
      explained(provider, () =>
        readCompletionText(
          provider,
          [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          VERDICT_MAX_TOKENS,
        ),
      ),
  };
}
