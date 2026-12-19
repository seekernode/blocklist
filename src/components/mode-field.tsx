import {
  Button,
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/components";

import { openModelSettings, useAIProviders } from "../lib/ai-providers";
import { INTERVENTION_HINTS, INTERVENTION_LABELS, type InterventionMode } from "../lib/blocklist";

const MODES = Object.keys(INTERVENTION_LABELS) as InterventionMode[];

/** What happens when you open something on a list, as one settings row. */
export function ModeField({
  id,
  label = "When you open something",
  value,
  onValueChange,
}: {
  id: string;
  label?: string;
  value: InterventionMode;
  onValueChange: (mode: InterventionMode) => void;
}) {
  const { data: ai } = useAIProviders();
  // AI check with no decision model would silently just negotiate; say so, and say where to fix it.
  const checkMissing = value === "aiCheck" && ai !== undefined && ai.aiCheck === null;

  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldDescription>
          {checkMissing
            ? "No decision model is set up yet, so this just negotiates for now."
            : INTERVENTION_HINTS[value]}
        </FieldDescription>
        {checkMissing ? (
          <Button size="small" className="mt-1 self-start" onClick={openModelSettings}>
            Set Up Jev…
          </Button>
        ) : null}
      </FieldContent>
      <Select value={value} onValueChange={(next) => onValueChange(next as InterventionMode)}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {MODES.map((mode) => (
            <SelectItem key={mode} value={mode} sublabel={INTERVENTION_HINTS[mode]}>
              {INTERVENTION_LABELS[mode]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
