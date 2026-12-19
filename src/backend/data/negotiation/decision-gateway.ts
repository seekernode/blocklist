/**
 * A System One decision model (Jev): typed questions in, probabilities out,
 * at `<base>/systemone` — ScreenControl's `DecisionGateway`. Not a chat model,
 * so it has its own seam rather than a mode of the chat gateways. TypeSafe
 * (`https://api.typesafe.ai/v1`) and OpenRouter (`https://openrouter.ai/api/v1`)
 * both serve it with the same body. The key travels only in the Authorization
 * header.
 */

import { buildProbeBody, readProbeResult } from "../../domain/negotiation/ai-check";
import { httpFetch } from "../http";
import { describeRequestFailure, hostOf, HttpStatusError } from "./request-failure";

/** Decision models answer in about a second; anything slower should hand off. */
const REQUEST_TIMEOUT_MS = 15_000;

export interface DecisionEndpoint {
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string | null;
}

function urlFor(baseUrl: string): string {
  return `${baseUrl.trim().replace(/\/+$/, "")}/systemone`;
}

async function post(endpoint: DecisionEndpoint, body: string): Promise<string> {
  let response: Response;
  try {
    response = await httpFetch(urlFor(endpoint.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      body,
    });
  } catch (error) {
    const failure = describeRequestFailure(error, hostOf(endpoint.baseUrl));
    throw new Error(`${endpoint.name} could not be reached: ${failure?.reason ?? String(error)}`);
  }

  const text = await response.text().catch(() => "");
  if (!response.ok) {
    const failure = describeRequestFailure(
      new HttpStatusError(response.status, response.statusText, text.slice(0, 160)),
      hostOf(endpoint.baseUrl),
    );
    throw new Error(`${endpoint.name} refused the request: ${failure?.reason ?? response.status}`);
  }
  return text;
}

/** Sends the body built for the endpoint's model; returns the raw answer. Throws on any failure. */
export async function askDecisionModel(
  endpoint: DecisionEndpoint,
  build: (model: string) => string,
): Promise<string> {
  return post(endpoint, build(endpoint.model));
}

/** One tiny question, before anything is saved; returns a one-line result. */
export async function probeDecisionModel(endpoint: DecisionEndpoint): Promise<string> {
  const body = await post(endpoint, buildProbeBody(endpoint.model.trim()));
  const result = readProbeResult(body);
  if (result === null) {
    throw new Error(
      `That isn't a decision answer. Is this a Jev endpoint? It said: ${body.slice(0, 160)}`,
    );
  }
  return result;
}
