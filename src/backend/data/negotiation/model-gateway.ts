/**
 * One round trip to a model: a system message and a user message in, the reply
 * text out. ScreenControl's `ModelGateway`. The negotiator does not care which
 * model answers; reading the reply is `domain/negotiation/verdict.ts`'s job.
 */

export interface ModelGateway {
  /** How the user knows this model, for messages like "… could not be reached". */
  readonly name: string;
  complete(system: string, user: string): Promise<string>;
}

/** Nobody can answer: signed out, out of credits, unreachable, and so on. */
export class GatewayUnavailable extends Error {
  constructor(
    message: string,
    /** A short machine-readable reason, for the log. */
    readonly state: string,
  ) {
    super(message);
    this.name = "GatewayUnavailable";
  }
}
