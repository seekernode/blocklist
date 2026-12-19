import * as React from "react";

import {
  Dialog,
  Field,
  FieldGroup,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
} from "@/ui/components";
import { addressOf, normalizePatternRule, patternMatches } from "@main/domain/engine/pattern-match";

import {
  RULE_EFFECT_HINTS,
  RULE_EFFECT_LABELS,
  RULE_KIND_HINTS,
  RULE_KIND_LABELS,
  RULE_KIND_PLACEHOLDERS,
  type BlockRule,
  type RuleEffect,
  type RuleKind,
} from "../lib/blocklist";
import type { RuleSpec } from "../lib/commands";

type WebKind = Exclude<RuleKind, "app">;

const WEB_KINDS: WebKind[] = ["domain", "url", "pattern", "text"];
const EFFECTS: RuleEffect[] = ["block", "allow"];

const PATTERN_HELP =
  "Use * for anything: *.reddit.com, reddit.com/r/*. Or a regular expression between slashes: /reddit\\.com\\/r\\/(funny|pics)/";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The pattern as it would be stored, or why it can't be one. */
function checkPattern(raw: string): { value: string } | { error: string } {
  try {
    return { value: normalizePatternRule(raw) };
  } catch (error) {
    return { error: errorText(error) };
  }
}

/** Tries a pattern against an address typed with or without its scheme. */
function testPattern(pattern: string, sample: string): boolean | null {
  const trimmed = sample.trim();
  if (trimmed.length === 0) return null;
  const href = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const address = addressOf(href);
  return address ? patternMatches(pattern, address) : null;
}

/**
 * Edits a website, page, keyword, or pattern rule in place. Apps are swapped
 * through the app picker instead. Mounted only while open, so each edit starts
 * from the rule as it is.
 */
export function RuleEditDialog({
  rule,
  onClose,
  onSave,
}: {
  rule: BlockRule;
  onClose: () => void;
  onSave: (spec: RuleSpec) => Promise<unknown>;
}) {
  const [kind, setKind] = React.useState<WebKind>(rule.kind === "app" ? "domain" : rule.kind);
  const [value, setValue] = React.useState(rule.value);
  const [effect, setEffect] = React.useState<RuleEffect>(rule.effect ?? "block");
  const [sample, setSample] = React.useState("");

  const trimmed = value.trim();
  const pattern = kind === "pattern" && trimmed.length > 0 ? checkPattern(trimmed) : null;
  const patternError = pattern && "error" in pattern ? pattern.error : undefined;
  const verdict = pattern && "value" in pattern ? testPattern(pattern.value, sample) : null;
  const unchanged =
    kind === rule.kind && trimmed === rule.value && effect === (rule.effect ?? "block");

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Edit Rule"
      size="large"
      confirmLabel="Save"
      confirmDisabled={trimmed.length === 0 || unchanged || patternError !== undefined}
      onConfirm={async () => {
        await onSave({ kind, value: trimmed, effect });
      }}
    >
      <FieldGroup>
        <Field label="When it matches" description={RULE_EFFECT_HINTS[effect]}>
          <Select value={effect} onValueChange={(next) => setEffect(next as RuleEffect)}>
            <SelectTrigger aria-label="When it matches">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EFFECTS.map((entry) => (
                <SelectItem key={entry} value={entry} sublabel={RULE_EFFECT_HINTS[entry]}>
                  {RULE_EFFECT_LABELS[entry]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Type" description={RULE_KIND_HINTS[kind]}>
          <Select value={kind} onValueChange={(next) => setKind(next as WebKind)}>
            <SelectTrigger aria-label="Type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WEB_KINDS.map((entry) => (
                <SelectItem key={entry} value={entry} sublabel={RULE_KIND_HINTS[entry]}>
                  {RULE_KIND_LABELS[entry]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field
          label={RULE_KIND_LABELS[kind]}
          description={kind === "pattern" ? PATTERN_HELP : undefined}
          error={patternError}
          orientation="vertical"
        >
          <Input
            autoFocus
            aria-label={RULE_KIND_LABELS[kind]}
            className={kind === "pattern" ? "w-full font-mono" : "w-full"}
            placeholder={RULE_KIND_PLACEHOLDERS[kind]}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
        {kind === "pattern" ? (
          <Field
            label="Try an address"
            description={
              verdict === null ? (
                "Type an address to see whether this pattern matches it."
              ) : !verdict ? (
                <Text variant="small" color="secondary">
                  Not matched — this rule doesn’t apply to it
                </Text>
              ) : effect === "allow" ? (
                <Text variant="small" color="green">
                  Matches — allowed unless a more specific rule blocks it
                </Text>
              ) : (
                <Text variant="small" color="red">
                  Matches — blocked unless a more specific rule allows it
                </Text>
              )
            }
            orientation="vertical"
          >
            <Input
              aria-label="Address to try"
              className="w-full"
              placeholder="old.reddit.com/r/funny"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              disabled={patternError !== undefined}
              value={sample}
              onChange={(event) => setSample(event.target.value)}
            />
          </Field>
        ) : null}
      </FieldGroup>
    </Dialog>
  );
}
