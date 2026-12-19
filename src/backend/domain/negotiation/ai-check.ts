/**
 * The AI check: one call to a System One decision model (Jev) that answers
 * typed questions about an unlock request instead of writing a reply —
 * ScreenControl's `AiCheck`, redesigned from tests against the real model.
 * Clear cases are settled here in about a second; the ones it is unsure about
 * go to the chat negotiator.
 *
 * The protocol (`POST <base>/systemone`, served by TypeSafe and OpenRouter):
 * `{ model, state, questions }` in, where each question is a `noul` (a yes/no
 * answered as a probability) or a `choice` among named criteria; `{ answers,
 * model }` out. A choice answer carries a probability for every option.
 *
 * Two questions, one judgment each (TypeSafe's own advice):
 * - `decision`: allow, or which kind of refusal. Jev weighs everything itself
 *   — reason, both sets of rules, time of day, today's usage — and the
 *   probability of `allow` decides.
 * - `time`: how long the need takes, from options calculated per request and
 *   capped at the list's ceiling. Its median is the pass.
 *
 * Why this shape: 21 scenarios × several designs against jev-1.13. Two
 * separate yes/no scores ("genuine", "meets the rules") made any middling one
 * "unsure", and with no rules at all the rules score sat at 0.5. One combined
 * allow-for-N-minutes question once refused "my mom is in hospital". This
 * shape, plus the note that the stricter rule wins and that the user's word
 * that a condition is met is taken, made no wrong-direction call in 42 runs.
 *
 * Pure: the request body, the reading of the answers and the decision are all
 * plain unit tests.
 */

import { isRecord } from "../model/blocklist-model.js";

export interface AICheckRequest {
  label: string;
  listName: string;
  /** The list's own instructions: its rules. */
  listRules: string;
  /** The house rules: what the user allows everywhere. Not the negotiator's behaviour instructions. */
  instructions: string;
  reason: string;
  localTime: string;
  minutesUsedToday: number;
  passesToday: number;
  /** The most one pass may be for, from the list's limits; null when there is no ceiling. */
  ceilingMinutes: number | null;
}

export const DECISION = "decision";
export const TIME = "time";

/** At or above this the request is allowed; at or below DENY_AT refused; between is unsure. */
export const ALLOW_AT = 0.7;
export const DENY_AT = 0.3;

/** Jev leans short; a pass of under two minutes is rarely enough to do anything. */
export const MIN_PASS_MINUTES = 2;

const HOW_RULES_COMBINE =
  "House rules apply to every list. When house rules and this list's rules disagree, the stricter one wins. " +
  "When a rule requires something (a task done first), the reason must say it is met; take the user's word for it.";

export type DenyReason = "vague" | "rules" | "untimed";

const DECISION_OPTIONS: Record<"allow" | `deny_${DenyReason}`, string> = {
  allow:
    "Allow: a genuine, specific need with a clear end that the rules permit right now, including urgent personal or family matters.",
  deny_vague: 'Refuse: the reason is vague, boredom, habit or "just checking".',
  deny_rules: "Refuse: it breaks the user's rules, or skips something they require.",
  deny_untimed: "Refuse: there is no clear task with an end.",
};

const DENY_MESSAGES: Record<DenyReason, string> = {
  vague: "That reason is too general. Say what exactly you need it for.",
  rules: "That doesn't meet your rules for this list.",
  untimed: "There's no clear task with an end. Name the one thing you need to do.",
};
const DEFAULT_DENY = "Not this time. Try a more specific reason.";

/** With no ceiling, the longest option offered: a working day. */
export const MAX_UNCAPPED_MINUTES = 480;
/** Option keys are `m_<minutes>`, so any choice reads straight back as minutes. */
const OPTION_PREFIX = "m_";

/** Steps that widen as the time grows: precision matters for 7 vs 8 minutes, not 4 h 7 vs 4 h 8. */
const SCALE: Array<{ from: number; to: number; step: number }> = [
  { from: 1, to: 10, step: 1 },
  { from: 12, to: 30, step: 2 },
  { from: 35, to: 60, step: 5 },
  { from: 70, to: 120, step: 10 },
  { from: 135, to: 240, step: 15 },
  { from: 270, to: MAX_UNCAPPED_MINUTES, step: 30 },
];

const MAX_RULE_MINUTES = 24 * 60;

function noul(instructions: string) {
  return { type: "noul", instructions };
}

function choice(instructions: string, criteria: Record<string, string>) {
  return { type: "choice", instructions, criteria };
}

/** Minute values rules name ("300 minutes", "5 hours"), so the check can grant them exactly. */
export function ruleMinutes(rules: string): number[] {
  const found: number[] = [];
  for (const match of rules.matchAll(/(\d{1,4})\s*(?:minutes|minute|mins|min)\b/gi)) {
    found.push(Number(match[1]));
  }
  for (const match of rules.matchAll(/(\d{1,2})\s*(?:hours|hour|hrs|hr|h)\b/gi)) {
    found.push(Number(match[1]) * 60);
  }
  return [...new Set(found.filter((minutes) => minutes >= 1 && minutes <= MAX_RULE_MINUTES))].sort(
    (a, b) => a - b,
  );
}

/**
 * The lengths Jev may choose between, calculated per request so it never
 * picks more than the list allows: the widening scale up to the ceiling, plus
 * the ceiling itself and any length the rules name. Kept to a few dozen at
 * most: near-identical choices (47 vs 48 minutes) make the answer less sure
 * without making it more accurate.
 */
export function timeOptions(ceiling: number | null, fromRules: number[] = []): number[] {
  const top = Math.max(1, ceiling ?? MAX_UNCAPPED_MINUTES);
  const values = new Set<number>([top]);
  for (const { from, to, step } of SCALE) {
    for (let minutes = from; minutes <= Math.min(to, top); minutes += step) values.add(minutes);
  }
  for (const minutes of fromRules) if (minutes <= top) values.add(minutes);
  return [...values].sort((a, b) => a - b);
}

function timeCriteria(request: AICheckRequest): Record<string, string> {
  const named = ruleMinutes(`${request.listRules}\n${request.instructions}`);
  return Object.fromEntries(
    timeOptions(request.ceilingMinutes, named).map((minutes) => [
      `${OPTION_PREFIX}${minutes}`,
      `${minutes} minutes${named.includes(minutes) ? " (a length the rules name)" : ""}`,
    ]),
  );
}

export function buildAICheckBody(model: string, request: AICheckRequest): string {
  return JSON.stringify({
    model,
    state: {
      app: "Block List blocks distracting websites and apps on a Mac; the user set every rule here.",
      house_rules: request.instructions.trim() || "(none)",
      list: request.listName,
      list_rules: request.listRules.trim() || "(none)",
      how_rules_combine: HOW_RULES_COMBINE,
      wants: request.label,
      reason: request.reason.trim(),
      local_time: request.localTime,
      minutes_used_today: request.minutesUsedToday,
      passes_already_today: request.passesToday,
      longest_pass_allowed_minutes: request.ceilingMinutes ?? "no limit",
    },
    questions: {
      [DECISION]: choice(
        "Weighing the reason, the house rules and this list's rules (the stricter wins), the time of day and today's usage, what should happen to this request?",
        DECISION_OPTIONS,
      ),
      [TIME]: choice(
        "If allowed, how much time does the stated need actually take, within what the rules allow? Choose the shortest length that covers it.",
        timeCriteria(request),
      ),
    },
  });
}

/** The smallest real request: one yes/no question, so a connection test costs next to nothing. */
export function buildProbeBody(model: string): string {
  return JSON.stringify({
    model,
    state: { message: "This is a connection test from Block List." },
    questions: { test: noul("Is this message a connection test?") },
  });
}

function parseRoot(body: string): Record<string, unknown> | null {
  try {
    const root: unknown = JSON.parse(body);
    return isRecord(root) ? root : null;
  } catch {
    return null;
  }
}

function probabilitiesOf(answer: unknown): Record<string, number> | null {
  if (!isRecord(answer) || !isRecord(answer.probabilities)) return null;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(answer.probabilities)) {
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** "yes 0.98 (jev-1.13.0)" from a probe answer, or null when the body is not one. */
export function readProbeResult(body: string): string | null {
  const root = parseRoot(body);
  const answers = root && isRecord(root.answers) ? root.answers : null;
  const test = answers && isRecord(answers.test) ? answers.test : null;
  if (!test || typeof test.noul !== "number") return null;
  const model = typeof root?.model === "string" ? root.model : "";
  return `yes ${test.noul.toFixed(2)}${model ? ` (${model})` : ""}`;
}

export interface AICheckAnswers {
  /** The probability Jev puts on allowing. */
  allow: number;
  /** The likeliest kind of refusal. */
  denyReason: DenyReason | null;
  /** The median of the time distribution; null when the time answer is missing. */
  minutes: number | null;
}

/** The length at which half the probability is used up: steadier than the single likeliest option. */
function medianMinutes(probabilities: Record<string, number>): number | null {
  const entries = Object.entries(probabilities)
    .filter(([key]) => key.startsWith(OPTION_PREFIX))
    .map(([key, p]) => [Number(key.slice(OPTION_PREFIX.length)), p] as const)
    .filter(([minutes]) => Number.isInteger(minutes) && minutes > 0)
    .sort((a, b) => a[0] - b[0]);
  const total = entries.reduce((sum, [, p]) => sum + p, 0);
  if (total <= 0) return null;
  let seen = 0;
  for (const [minutes, p] of entries) {
    seen += p / total;
    if (seen >= 0.5) return minutes;
  }
  return entries[entries.length - 1]?.[0] ?? null;
}

/** What the model answered; null when the body is not a System One answer. */
export function parseAICheck(body: string): AICheckAnswers | null {
  const root = parseRoot(body);
  const answers = root && isRecord(root.answers) ? root.answers : null;
  if (!answers) return null;

  const decision = probabilitiesOf(answers[DECISION]);
  if (!decision || decision.allow === undefined) return null;

  const denials = (Object.keys(DENY_MESSAGES) as DenyReason[])
    .map((reason) => [reason, decision[`deny_${reason}`] ?? 0] as const)
    .sort((a, b) => b[1] - a[1]);
  const time = probabilitiesOf(answers[TIME]);

  return {
    allow: decision.allow,
    denyReason: denials[0] && denials[0][1] > 0 ? denials[0][0] : null,
    minutes: time ? medianMinutes(time) : null,
  };
}

export type AICheckDecision =
  | { kind: "allow"; minutes: number; message: string }
  | { kind: "deny"; message: string }
  /** Neither clearly yes nor clearly no: worth a chat model's judgement. */
  | { kind: "unsure" };

/** The list's limits clamp the minutes afterwards, as for any verdict. */
export function decideAICheck(answers: AICheckAnswers): AICheckDecision {
  if (answers.allow <= DENY_AT) {
    return {
      kind: "deny",
      message: answers.denyReason ? DENY_MESSAGES[answers.denyReason] : DEFAULT_DENY,
    };
  }
  if (answers.allow >= ALLOW_AT) {
    const minutes = Math.max(MIN_PASS_MINUTES, answers.minutes ?? MIN_PASS_MINUTES);
    return { kind: "allow", minutes, message: `Allowed for ${minutes} min.` };
  }
  return { kind: "unsure" };
}
