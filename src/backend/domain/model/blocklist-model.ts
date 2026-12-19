/**
 * The block list model: types, defaults, normalisation, and sanitising.
 *
 * Pure (no disk, no cache), like everything under `domain/`.
 * Persistence lives in `data/config/config-store.ts`; how a list's rules are
 * canonicalised lives in `domain/list/rule-set.ts`.
 */

import { randomUUID } from "crypto";

import {
  DEFAULT_SCHEDULE,
  parseTimeOfDay,
  type Schedule,
  type ScheduleMode,
  type ScheduleWindow,
} from "../schedule/schedule.js";

/**
 * How a list behaves when you hit it.
 * - `block` offers no way through.
 * - `reason` grants a fixed pass once you write down why.
 * - `negotiate` asks the AI to decide, inside the policy's hard caps.
 */
/**
 * - `aiCheck`: a decision model (Jev) judges the reason in about a second; what
 *   it is unsure about, or can't answer, goes to the chat negotiator.
 */
export type InterventionMode = "block" | "reason" | "negotiate" | "aiCheck";

export const INTERVENTION_MODES: InterventionMode[] = ["block", "reason", "negotiate", "aiCheck"];

/**
 * Limits use 0 to mean "no limit" so the negotiator can hand out hours when a
 * task plainly needs them. A cap of 0 previously meant "never allow anything",
 * which was never a useful setting.
 */
export const NO_LIMIT = 0;

export interface InterventionPolicy {
  /** 0 = no ceiling on a single pass. */
  maxMinutesPerPass: number;
  /** 0 = unlimited passes per target per day. */
  maxPassesPerSitePerDay: number;
  /** 0 = no daily minute budget. */
  dailyTotalMinutes: number;
  /** Minutes granted by a written reason, and by the fallback when AI is down. */
  reasonPassMinutes: number;
  /** Seconds to wait before the request form unlocks. */
  breatheSeconds: number;
  minReasonLength: number;
  defaultMode: InterventionMode;
  /** Free-text rules the negotiator is told to hold you to. */
  houseRules: string;
  /** Per-list instructions live on the list itself; see `BlockList.instructions`. */
  /**
   * Extra instructions appended to the negotiator's built-in system prompt.
   * Additive: the built-in instructions always stay in place.
   */
  customInstructions: string;
  /** Windows where no pass is granted, whatever the reason. */
  alwaysBlockedWindows: ScheduleWindow[];
  /** Minutes of warning before a scheduled list starts blocking; 0 is off. */
  headsUpMinutes: number;
}

export const DEFAULT_POLICY: InterventionPolicy = {
  maxMinutesPerPass: NO_LIMIT,
  maxPassesPerSitePerDay: 3,
  dailyTotalMinutes: NO_LIMIT,
  reasonPassMinutes: 5,
  breatheSeconds: 10,
  minReasonLength: 12,
  defaultMode: "block",
  houseRules: "",
  customInstructions: "",
  alwaysBlockedWindows: [],
  headsUpMinutes: 5,
};

/** Long instructions cost tokens on every request, so keep them bounded. */
export const MAX_CUSTOM_INSTRUCTIONS = 2000;

/**
 * - `domain` blocks a host and every subdomain of it.
 * - `url` blocks one exact address, path and query included.
 * - `text` blocks any address containing the text.
 * - `pattern` blocks addresses matching a wildcard or a regular expression
 *   (see `engine/pattern-match.ts`).
 * - `app` blocks a macOS application by bundle id.
 */
export type RuleKind = "domain" | "url" | "text" | "pattern" | "app";

export const RULE_KINDS: RuleKind[] = ["domain", "url", "text", "pattern", "app"];

/**
 * What a rule does when it matches. `allow` carves an exception out of the
 * same list's broader block rules (see `engine/block-decision.ts`); it never
 * affects another list.
 */
export type RuleEffect = "block" | "allow";

export const RULE_EFFECTS: RuleEffect[] = ["block", "allow"];

export interface BlockRule {
  id: string;
  kind: RuleKind;
  /** Omitted for block, the default, so older configs read unchanged. */
  effect?: "allow";
  /** Already normalized for its kind; compare against it directly. */
  value: string;
  /** Display name, for kinds whose value isn't readable. Apps use this. */
  label?: string;
}

/**
 * How generous one list is. Every field is optional: null falls back to the
 * matching default in Settings, so a list only states what it changes. As with
 * the defaults, 0 means "no limit" for the pass and minute caps.
 */
export interface ListLimits {
  maxMinutesPerPass: number | null;
  /** Passes per site or app per day. */
  maxPassesPerDay: number | null;
  /** Minutes this list may hand out per day, across everything in it. */
  dailyMinutes: number | null;
  reasonPassMinutes: number | null;
  breatheSeconds: number | null;
  minReasonLength: number | null;
}

export const EMPTY_LIMITS: ListLimits = {
  maxMinutesPerPass: null,
  maxPassesPerDay: null,
  dailyMinutes: null,
  reasonPassMinutes: null,
  breatheSeconds: null,
  minReasonLength: null,
};

export const LIMIT_RANGES: Record<keyof ListLimits, [number, number]> = {
  maxMinutesPerPass: [0, 1440],
  maxPassesPerDay: [0, 50],
  dailyMinutes: [0, 1440],
  reasonPassMinutes: [1, 240],
  breatheSeconds: [0, 300],
  minReasonLength: [0, 500],
};

/** Lenient on shape, strict on range: anything unusable becomes "use the default". */
export function sanitizeLimits(value: unknown): ListLimits {
  const raw = isRecord(value) ? value : {};
  const out: ListLimits = { ...EMPTY_LIMITS };

  for (const key of Object.keys(LIMIT_RANGES) as Array<keyof ListLimits>) {
    const candidate = raw[key];
    if (typeof candidate !== "number" || !Number.isFinite(candidate)) continue;
    const [min, max] = LIMIT_RANGES[key];
    out[key] = Math.min(max, Math.max(min, Math.round(candidate)));
  }
  return out;
}

/** The limits actually in force for a list, after falling back to the defaults. */
export interface EffectiveLimits {
  maxMinutesPerPass: number;
  maxPassesPerDay: number;
  dailyMinutes: number;
  reasonPassMinutes: number;
  breatheSeconds: number;
  minReasonLength: number;
}

export function effectiveLimits(
  list: BlockList | null,
  policy: InterventionPolicy,
): EffectiveLimits {
  const own = list?.limits ?? EMPTY_LIMITS;
  return {
    maxMinutesPerPass: own.maxMinutesPerPass ?? policy.maxMinutesPerPass,
    maxPassesPerDay: own.maxPassesPerDay ?? policy.maxPassesPerSitePerDay,
    dailyMinutes: own.dailyMinutes ?? policy.dailyTotalMinutes,
    reasonPassMinutes: own.reasonPassMinutes ?? policy.reasonPassMinutes,
    breatheSeconds: own.breatheSeconds ?? policy.breatheSeconds,
    minReasonLength: own.minReasonLength ?? policy.minReasonLength,
  };
}

export interface BlockList {
  id: string;
  name: string;
  enabled: boolean;
  rules: BlockRule[];
  schedule: Schedule;
  interventionMode: InterventionMode;
  /**
   * Instructions that apply only to this list, on top of the global ones.
   * The project-level counterpart to the app-wide custom instructions.
   */
  instructions: string;
  /** Overrides of the default limits. Null fields inherit. */
  limits: ListLimits;
  /** What one pass lets through; absent means `entry`. */
  passScope?: PassScope;
}

/**
 * - `entry`: the app or site asked for, plus anything the negotiator names.
 * - `list`: everything this list blocks, until the pass runs out.
 */
export type PassScope = "entry" | "list";

export interface BlockPageConfig {
  title: string;
  message: string;
}

export interface BlocklistConfig {
  /** Master switch. Gates every blocking path. */
  enabled: boolean;
  /** Whether the system proxy is currently pointed at our PAC file. */
  systemProxyEnabled: boolean;
  lists: BlockList[];
  blockPage: BlockPageConfig;
  policy: InterventionPolicy;
}

export const DEFAULT_BLOCK_PAGE: BlockPageConfig = {
  title: "Not right now",
  message: "This site is on your block list. Get back to what you were doing.",
};

export function createDefaultConfig(): BlocklistConfig {
  return {
    enabled: false,
    systemProxyEnabled: false,
    lists: [
      {
        id: randomUUID(),
        name: "Distractions",
        enabled: true,
        rules: [{ id: randomUUID(), kind: "domain", value: "example.com" }],
        schedule: { ...DEFAULT_SCHEDULE },
        interventionMode: "block",
        instructions: "",
        limits: { ...EMPTY_LIMITS },
      },
    ],
    blockPage: { ...DEFAULT_BLOCK_PAGE },
    policy: { ...DEFAULT_POLICY },
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// -- sanitizing -------------------------------------------------------------

export function sanitizeRules(value: unknown, legacyDomains: unknown): BlockRule[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry): BlockRule[] => {
      if (!isRecord(entry)) return [];
      const kind = entry.kind as RuleKind;
      if (!RULE_KINDS.includes(kind)) return [];
      if (typeof entry.value !== "string" || entry.value.trim().length === 0) return [];
      return [
        {
          id: typeof entry.id === "string" && entry.id.length > 0 ? entry.id : randomUUID(),
          kind,
          // A regular expression is case-sensitive to write (\D is not \d); it matches case-insensitively.
          value: kind === "pattern" ? entry.value.trim() : entry.value.trim().toLowerCase(),
          ...(entry.effect === "allow" ? { effect: "allow" as const } : {}),
          ...(typeof entry.label === "string" && entry.label.length > 0
            ? { label: entry.label }
            : {}),
        },
      ];
    });
  }

  // Config written before rule kinds existed stored a plain domain list.
  if (Array.isArray(legacyDomains)) {
    return legacyDomains.flatMap((domain): BlockRule[] =>
      typeof domain === "string" && domain.trim().length > 0
        ? [{ id: randomUUID(), kind: "domain", value: domain.trim().toLowerCase() }]
        : [],
    );
  }
  return [];
}

export function sanitizeSchedule(value: unknown): Schedule {
  if (!isRecord(value)) return { ...DEFAULT_SCHEDULE };

  const mode: ScheduleMode =
    value.mode === "during" || value.mode === "outside" ? value.mode : "always";

  const windows = Array.isArray(value.windows)
    ? value.windows.flatMap((entry): ScheduleWindow[] => {
        if (!isRecord(entry)) return [];
        if (typeof entry.start !== "string" || typeof entry.end !== "string") return [];
        if (parseTimeOfDay(entry.start) === null || parseTimeOfDay(entry.end) === null) return [];

        const days = Array.isArray(entry.days)
          ? [
              ...new Set(
                entry.days.filter(
                  (day): day is number => typeof day === "number" && day >= 0 && day <= 6,
                ),
              ),
            ].sort((a, b) => a - b)
          : [];
        if (days.length === 0) return [];

        return [
          {
            id: typeof entry.id === "string" && entry.id.length > 0 ? entry.id : randomUUID(),
            days,
            start: entry.start,
            end: entry.end,
          },
        ];
      })
    : [];

  return { mode, windows };
}

export function sanitizeMode(value: unknown, fallback: InterventionMode): InterventionMode {
  return INTERVENTION_MODES.includes(value as InterventionMode)
    ? (value as InterventionMode)
    : fallback;
}

function sanitizeNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function sanitizePolicy(value: unknown): InterventionPolicy {
  if (!isRecord(value)) return { ...DEFAULT_POLICY };

  return {
    // Minimum 0, not 1: 0 is NO_LIMIT, and clamping it to 1 would turn "no
    // ceiling" into a one-minute ceiling on the next load.
    maxMinutesPerPass: sanitizeNumber(
      value.maxMinutesPerPass,
      DEFAULT_POLICY.maxMinutesPerPass,
      0,
      1440,
    ),
    maxPassesPerSitePerDay: sanitizeNumber(
      value.maxPassesPerSitePerDay,
      DEFAULT_POLICY.maxPassesPerSitePerDay,
      0,
      50,
    ),
    dailyTotalMinutes: sanitizeNumber(
      value.dailyTotalMinutes,
      DEFAULT_POLICY.dailyTotalMinutes,
      0,
      1440,
    ),
    reasonPassMinutes: sanitizeNumber(
      value.reasonPassMinutes,
      DEFAULT_POLICY.reasonPassMinutes,
      1,
      240,
    ),
    breatheSeconds: sanitizeNumber(value.breatheSeconds, DEFAULT_POLICY.breatheSeconds, 0, 300),
    minReasonLength: sanitizeNumber(value.minReasonLength, DEFAULT_POLICY.minReasonLength, 0, 500),
    defaultMode: sanitizeMode(value.defaultMode, DEFAULT_POLICY.defaultMode),
    houseRules: typeof value.houseRules === "string" ? value.houseRules : "",
    customInstructions:
      typeof value.customInstructions === "string"
        ? value.customInstructions.slice(0, MAX_CUSTOM_INSTRUCTIONS)
        : "",
    alwaysBlockedWindows: sanitizeSchedule({
      mode: "during",
      windows: value.alwaysBlockedWindows,
    }).windows,
    headsUpMinutes: sanitizeNumber(value.headsUpMinutes, DEFAULT_POLICY.headsUpMinutes, 0, 60),
  };
}

export function sanitizeConfig(value: unknown): BlocklistConfig {
  const fallback = createDefaultConfig();
  if (!isRecord(value)) return fallback;

  const lists = Array.isArray(value.lists)
    ? value.lists.flatMap((entry): BlockList[] => {
        if (!isRecord(entry)) return [];
        const name = typeof entry.name === "string" ? entry.name.trim() : "";
        if (name.length === 0) return [];
        return [
          {
            id: typeof entry.id === "string" && entry.id.length > 0 ? entry.id : randomUUID(),
            name,
            enabled: entry.enabled !== false,
            rules: sanitizeRules(entry.rules, entry.domains),
            schedule: sanitizeSchedule(entry.schedule),
            interventionMode: sanitizeMode(entry.interventionMode, "block"),
            instructions:
              typeof entry.instructions === "string"
                ? entry.instructions.slice(0, MAX_CUSTOM_INSTRUCTIONS)
                : "",
            limits: sanitizeLimits(entry.limits),
            ...(entry.passScope === "list" ? { passScope: "list" as const } : {}),
          },
        ];
      })
    : fallback.lists;

  const blockPage = isRecord(value.blockPage) ? value.blockPage : {};
  const title = typeof blockPage.title === "string" ? blockPage.title.trim() : "";
  const message = typeof blockPage.message === "string" ? blockPage.message.trim() : "";

  return {
    enabled: value.enabled === true,
    systemProxyEnabled: value.systemProxyEnabled === true,
    lists,
    blockPage: {
      title: title.length > 0 ? title : DEFAULT_BLOCK_PAGE.title,
      message: message.length > 0 ? message : DEFAULT_BLOCK_PAGE.message,
    },
    policy: sanitizePolicy(value.policy),
  };
}
