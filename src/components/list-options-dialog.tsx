import * as React from "react";

import { cn } from "@/ui/utils";
import {
  Dialog,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
  Input,
  NumberInput,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsRoot,
  TabsTrigger,
  Text,
  Textarea,
} from "@/ui/components";

import {
  LIMIT_FIELDS,
  MAX_CUSTOM_INSTRUCTIONS,
  PASS_SCOPE_HINTS,
  PASS_SCOPE_LABELS,
  type BlockList,
  type InterventionMode,
  type ListLimits,
  type PassScope,
  type Schedule,
  type ScheduleMode,
} from "../lib/blocklist";
import { ModeField } from "./mode-field";
import { isScheduleInvalid, ScheduleEditor, scheduleToSave } from "./schedule-editor";
import { Dot } from "./status-dot";

interface ListOptionsDialogProps {
  list: BlockList;
  /** The Settings value each limit falls back to when left empty. */
  defaults: Record<keyof ListLimits, number>;
  onClose: () => void;
  onRequestDelete: () => void;
  onSave: (options: {
    name: string;
    mode: InterventionMode;
    schedule: Schedule;
    instructions: string;
    limits: ListLimits;
    passScope: PassScope;
  }) => Promise<unknown>;
}

type OptionsTab = "general" | "schedule" | "limits" | "instructions";

const SCHEDULE_LABELS: Record<ScheduleMode, string> = {
  always: "Always",
  during: "During set hours",
  outside: "Outside set hours",
};

const SCHEDULE_HINTS: Record<ScheduleMode, string> = {
  always: "This list is enforced whenever blocking is on.",
  during: "Blocked inside these windows, allowed the rest of the time.",
  outside: "Allowed inside these windows, blocked the rest of the time.",
};


function describeFallback(value: number, unit: string | undefined, zeroIsUnlimited: boolean) {
  if (zeroIsUnlimited && value === 0) return "No limit";
  return unit ? `${value} ${unit}` : String(value);
}

/**
 * Every tab shares one fixed-height panel that scrolls on its own, so switching
 * tabs never resizes the dialog.
 */
function TabPanel({
  value,
  className,
  children,
}: {
  value: OptionsTab;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <TabsContent value={value} className="min-h-0 flex-1">
      <ScrollArea className="h-full" fadeEdges>
        <div className={cn("flex flex-col pb-1", className)}>{children}</div>
      </ScrollArea>
    </TabsContent>
  );
}

/** A tab label that flags when something on that tab blocks saving. */
function TabLabel({ children, invalid }: { children: React.ReactNode; invalid: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      {children}
      {invalid ? <Dot tone="orange" label="Needs attention" /> : null}
    </span>
  );
}

function PassScopeField({
  id,
  value,
  onValueChange,
}: {
  id: string;
  value: PassScope;
  onValueChange: (scope: PassScope) => void;
}) {
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor={id}>A pass unlocks</FieldLabel>
        <FieldDescription>{PASS_SCOPE_HINTS[value]}</FieldDescription>
      </FieldContent>
      <Select value={value} onValueChange={(next) => onValueChange(next as PassScope)}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(PASS_SCOPE_LABELS) as PassScope[]).map((scope) => (
            <SelectItem key={scope} value={scope} sublabel={PASS_SCOPE_HINTS[scope]}>
              {PASS_SCOPE_LABELS[scope]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

/**
 * Mounted only while open, so the list's stored settings are simply the initial
 * state. Seeding from an effect instead would let any incoming state broadcast
 * reset edits the user is in the middle of making.
 */
export function ListOptionsDialog({
  list,
  defaults,
  onClose,
  onRequestDelete,
  onSave,
}: ListOptionsDialogProps) {
  const [tab, setTab] = React.useState<OptionsTab>("general");
  const [name, setName] = React.useState(list.name);
  const [instructions, setInstructions] = React.useState(list.instructions);
  const [limits, setLimits] = React.useState<ListLimits>(list.limits);
  const [intervention, setIntervention] = React.useState<InterventionMode>(list.interventionMode);
  const [schedule, setSchedule] = React.useState<Schedule>(list.schedule);
  const [passScope, setPassScope] = React.useState<PassScope>(list.passScope ?? "entry");

  const nameInvalid = name.trim().length === 0;
  const scheduleInvalid = isScheduleInvalid(schedule);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="List Options"
      description={`How “${list.name}” is enforced.`}
      size="large"
      confirmLabel="Save"
      confirmDisabled={nameInvalid || scheduleInvalid}
      destructiveAction={{ label: "Delete List…", onClick: onRequestDelete }}
      onConfirm={async () => {
        await onSave({
          name: name.trim(),
          mode: intervention,
          schedule: scheduleToSave(schedule),
          instructions,
          limits,
          passScope,
        });
      }}
    >
      <TabsRoot
        value={tab}
        onValueChange={(value) => setTab(value as OptionsTab)}
        className="flex h-[min(30rem,52vh)] flex-col gap-4"
      >
        <Tabs variant="filled" className="shrink-0 self-center">
          <TabsTrigger value="general">
            <TabLabel invalid={nameInvalid}>General</TabLabel>
          </TabsTrigger>
          <TabsTrigger value="schedule">
            <TabLabel invalid={scheduleInvalid}>Schedule</TabLabel>
          </TabsTrigger>
          <TabsTrigger value="limits">Limits</TabsTrigger>
          <TabsTrigger value="instructions">Instructions</TabsTrigger>
        </Tabs>

        <TabPanel value="general">
          <FieldGroup>
            <Field label="Name" error={nameInvalid ? "A list needs a name." : undefined}>
              <Input
                aria-label="Name"
                aria-invalid={nameInvalid}
                className="w-64"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <ModeField id="list-mode" value={intervention} onValueChange={setIntervention} />
            {/* A hard block grants no passes, so there is nothing to scope. */}
            {intervention !== "block" ? (
              <PassScopeField id="list-pass-scope" value={passScope} onValueChange={setPassScope} />
            ) : null}
          </FieldGroup>
        </TabPanel>

        <TabPanel value="schedule" className="flex flex-col gap-4">
          <ScheduleEditor
            id="schedule-mode"
            label="Applies"
            value={schedule}
            onChange={setSchedule}
            modeLabels={SCHEDULE_LABELS}
            hints={SCHEDULE_HINTS}
          />
        </TabPanel>

        <TabPanel value="limits" className="flex flex-col gap-4">
          {/* Limits only govern a way through, so a hard-blocked list has none. */}
          {intervention === "block" ? (
            <Text as="p" color="tertiary" align="center" className="px-6 pt-10">
              A hard block never lets anything through, so there is nothing to limit. Choose
              &ldquo;Write a reason&rdquo; or &ldquo;Negotiate&rdquo; on the General tab to set
              limits.
            </Text>
          ) : (
            <FieldSet
              title="Limits for this list"
              description="Leave a field empty to use the default from Settings."
            >
              {LIMIT_FIELDS.map((field) => (
                <Field
                  key={field.key}
                  label={field.label}
                  description={`Default: ${describeFallback(defaults[field.key], field.unit, field.zeroIsUnlimited)}${field.zeroIsUnlimited ? " · 0 means no limit" : ""}`}
                >
                  <NumberInput
                    size="small"
                    aria-label={field.label}
                    className="w-28 shrink-0"
                    unit={field.unit}
                    min={field.min}
                    max={field.max}
                    placeholder={
                      field.zeroIsUnlimited && defaults[field.key] === 0
                        ? "∞"
                        : String(defaults[field.key])
                    }
                    value={limits[field.key]}
                    onValueChange={(value) =>
                      setLimits((current) => ({ ...current, [field.key]: value }))
                    }
                  />
                </Field>
              ))}
            </FieldSet>
          )}
        </TabPanel>

        <TabPanel value="instructions" className="flex flex-col gap-2">
          <Text as="h3" variant="strong">
            Instructions for this list
          </Text>
          <Textarea
            size="large"
            aria-label="Instructions for this list"
            className="max-h-64"
            maxLength={MAX_CUSTOM_INSTRUCTIONS}
            placeholder="Only unlock this once I confirm I've done my morning meditation, supertask, and read Rules for Life."
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
          />
          <div className="flex items-start justify-between gap-3">
            <Text variant="small" color="tertiary">
              {intervention === "negotiate" || intervention === "aiCheck"
                ? "The negotiator and the AI check read these as this list’s rules. They take precedence over the app-wide ones in Settings, but can’t raise a limit."
                : "Only used when this list negotiates or runs the AI check. Switch on the General tab to use them."}
            </Text>
            <Text variant="small" color="quaternary" className="shrink-0 tabular-nums">
              {instructions.length} / {MAX_CUSTOM_INSTRUCTIONS}
            </Text>
          </div>
        </TabPanel>
      </TabsRoot>
    </Dialog>
  );
}
