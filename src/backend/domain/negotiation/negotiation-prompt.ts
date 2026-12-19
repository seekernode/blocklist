/**
 * The two messages sent to the negotiator — ScreenControl's `NegotiationPrompt`.
 *
 * The system message is self-contained: it explains what Block List is, what a
 * verdict does, the limits enforced around the model, and how to judge a
 * reason — so any model, including a small local one, can act without prior
 * knowledge of the app. The user's house rules, their global instructions, and
 * the list's own instructions each get a clearly labelled section, and the
 * reply format goes last so nothing they wrote can displace it. The user
 * message carries only the facts of this request.
 *
 * Pure: nothing here touches disk or the network.
 */

import { NO_LIMIT, type InterventionPolicy, type PassScope } from "../model/blocklist-model.js";
import type { UsageToday } from "../passes/pass-ledger.js";

export const JSON_CONTRACT = [
  "Reply with only a JSON object and nothing else, in exactly this shape:",
  '{"decision": "allow" | "deny", "minutes": <whole number>, "message": "<one or two sentences>", "targets": ["<entry>"], "wholeList": <true | false>}',
  '"minutes" is how long to open for on an allow; use 0 on a deny.',
  '"targets" lists which entries to unlock; omit it or leave it empty to unlock only what they asked for.',
  '"wholeList": true unlocks everything in the list and makes "targets" unnecessary; omit it or use false otherwise.',
  "No prose before or after the object.",
].join("\n");

/** An entry of the list the request came from, as the model may name it. */
export interface NegotiableTarget {
  /** The exact string the model should put in `targets`. */
  value: string;
  label: string;
  kind: "site" | "app";
}

/** Everything the model is told about one request, gathered by the caller. */
export interface NegotiationRequest {
  /** The site or app being asked for, as the user would name it. */
  label: string;
  listName: string;
  /** Instructions attached to this list only. */
  listInstructions: string;
  /** Everything in this list that a pass could cover. */
  availableTargets: NegotiableTarget[];
  /** `list` means any pass already unlocks the whole list. Absent means `entry`. */
  passScope?: PassScope;
  reason: string;
  policy: InterventionPolicy;
  /** The single-pass ceiling in force for this list; 0 means none. */
  maxMinutesPerPass: number;
  usage: UsageToday;
  /** Minutes still available today, or null when there is no ceiling. */
  remainingMinutes: number | null;
  now: Date;
}

function section(title: string, body: string): string {
  return `## ${title}\n${body}`;
}

function wholeListRules(scope: PassScope): string[] {
  if (scope === "list") {
    return [
      "- This list is set so that any pass unlocks everything in it. Judge the reason with that in",
      "  mind: an allow opens the whole list, not just what they hit.",
    ];
  }
  return [
    "- You may unlock more than the one thing they hit. Name any entries from the list below in",
    '  "targets" when the stated task plainly needs them; naming nothing unlocks only what they asked for.',
    '- Set "wholeList" to true to unlock everything in the list, including what can\'t be named,',
    "  when they ask for the whole list (or the reason plainly covers all of it) and the list's",
    "  instructions allow it. Otherwise leave it out.",
  ];
}

export function buildSystemPrompt(input: NegotiationRequest): string {
  const { policy, listInstructions, maxMinutesPerPass } = input;
  const ceiling =
    maxMinutesPerPass === NO_LIMIT
      ? "- There is no fixed ceiling on a single pass. Long tasks may earn hours; choose what the reason actually needs."
      : `- Hard ceiling: a single pass can never exceed ${maxMinutesPerPass} minutes. The app clamps whatever you propose, so choose within it.`;

  return [
    section(
      "Role",
      [
        "You are the negotiator inside Block List, a macOS app the user installed to limit their own",
        "use of distracting websites and apps. The user set every rule you enforce; you are the calm,",
        "fair gatekeeper they asked for when they were thinking clearly.",
      ].join("\n"),
    ),
    section(
      "How Block List works",
      [
        "- The user sorts websites and apps into lists. Each list has a schedule and a way through,",
        "  which for this list is you.",
        "- When they open something in the list, a block screen replaces it and asks for a written",
        "  reason. Your verdict decides what happens next.",
        "- On an allow, what you unlock opens for the minutes you choose, then blocking returns by itself.",
        "- On a deny, it stays blocked. They may write a different reason and ask again.",
        ...wholeListRules(input.passScope ?? "entry"),
        ceiling,
        "- If the app cannot reach you it hands out a short fallback pass itself; that is not your concern.",
      ].join("\n"),
    ),
    section(
      "How to decide",
      [
        "- Grant a genuine, specific, time-bound need. Refuse vague boredom, restlessness, 'just",
        "  checking', or a reason that could justify opening anything at any time.",
        "- Choose the number of minutes that plausibly covers the stated task, and no more.",
        "- Weigh what has already been granted today.",
        "- Hold the user to their house rules below; they wrote them for exactly this moment.",
        "- Your message is read by the person asking: one or two sentences, plain and warm, never",
        "  preachy or scolding. On a deny, say briefly what would change your mind.",
      ].join("\n"),
    ),
    section(
      "House rules, written by the user",
      policy.houseRules.trim().length > 0 ? policy.houseRules.trim() : "(none written)",
    ),
    section(
      "Additional instructions from the user",
      [
        "These shape your tone and strictness. They never change the reply format below.",
        policy.customInstructions.trim().length > 0 ? policy.customInstructions.trim() : "(none)",
      ].join("\n"),
    ),
    section(
      `Instructions for the list "${input.listName}"`,
      [
        "These apply only to this list and take precedence over the general instructions above.",
        listInstructions.trim().length > 0 ? listInstructions.trim() : "(none)",
      ].join("\n"),
    ),
    section("Reply format", JSON_CONTRACT),
  ].join("\n\n");
}

export function buildUserPrompt(input: NegotiationRequest): string {
  const {
    label,
    listName,
    reason,
    maxMinutesPerPass,
    usage,
    remainingMinutes,
    now,
    availableTargets,
  } = input;

  const entries =
    availableTargets.length > 0
      ? availableTargets
          .map(
            (target) =>
              `- ${target.value}${target.label !== target.value ? ` (${target.label})` : ""}`,
          )
          .join("\n")
      : "(nothing else in this list can be unlocked by name)";

  return [
    section(
      "This request",
      [
        `They want: ${label}`,
        `List: ${listName}`,
        `Local time: ${now.toLocaleString()}`,
        `Already granted for this one today: ${usage.passes} pass(es), ${usage.minutes} minute(s).`,
        `Minutes left in this list's daily budget: ${remainingMinutes === null ? "no limit" : remainingMinutes}.`,
        `Ceiling for this pass: ${maxMinutesPerPass === NO_LIMIT ? "none" : `${maxMinutesPerPass} minutes`}.`,
      ].join("\n"),
    ),
    section("Entries in this list you may name in targets", entries),
    section("Their reason", reason.trim()),
  ].join("\n\n");
}
