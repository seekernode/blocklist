import * as React from "react";

import { ChevronRight, Eye, Footprints, X } from "lucide-react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  FieldGroup,
  List,
  NumberInput,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Text,
  Textarea,
} from "@/ui/components";

import { AppPickerDialog } from "../components/app-picker-dialog";
import { BreakHoursDialog } from "../components/break-hours-dialog";
import { ContentSection, SectionNote, StatTile } from "../components/sections";
import { SymbolTile } from "../components/symbol-tile";
import { RuleIcon } from "../components/target-icon";
import { describeSchedule, formatClockTime, formatCountdown, useNow } from "../lib/blocklist";
import {
  AWAY_AFTER_OPTIONS,
  awayAfterFloor,
  BREAK_KIND_HINTS,
  BREAK_KIND_LABELS,
  breakCommands,
  DEFER_LABELS,
  DURATION_OPTIONS,
  EMERGENCY_PAUSE_OPTIONS,
  EMERGENCY_PER_DAY_OPTIONS,
  EMERGENCY_PHRASE,
  EVERY_OPTIONS,
  formatSeconds,
  OUTCOME_LABELS,
  SKIP_MODE_HINTS,
  SKIP_MODE_LABELS,
  useBreaks,
  type BreakEdit,
  type BreakKind,
  type BreakRecord,
  type BreaksView as BreaksState,
  type DeferSignal,
  type SkipMode,
} from "../lib/breaks";
import { useCommand } from "../lib/commands";

const KINDS: BreakKind[] = ["eye", "long"];
const SIGNALS: DeferSignal[] = ["away", "video", "call", "focus", "apps"];
const SKIP_MODES: SkipMode[] = ["gentle", "balanced", "strict", "negotiate"];
const POSTPONE_PRESETS = [5, 10, 15];
const PAUSE_PRESETS = [30, 60, 120];

const KIND_ICONS: Record<BreakKind, React.ComponentType> = { eye: Eye, long: Footprints };

function pauseLabel(minutes: number): string {
  return minutes < 60
    ? `For ${minutes} Minutes`
    : `For ${minutes / 60} Hour${minutes > 60 ? "s" : ""}`;
}

/** The headline card: what's next, or what's happening, and what can be done about it. */
function NowCard({
  view,
  now,
  run,
}: {
  view: BreaksState;
  now: number;
  run: (edit: BreakEdit) => void;
}) {
  const act = useCommand();
  const phase = view.phase;
  const pending = phase.type !== "working";
  const canPostpone = pending && view.postponesLeft !== 0 && view.settings.skipMode !== "negotiate";

  let label: string;
  let value: string;
  let detail: string;
  if (view.pausedUntilMs !== null) {
    label = "Breaks paused";
    value = formatCountdown(view.pausedUntilMs - now);
    detail = `Back at ${formatClockTime(view.pausedUntilMs)}`;
  } else if (phase.type === "onBreak") {
    label = `${BREAK_KIND_LABELS[phase.kind]} now`;
    value = formatCountdown(phase.endsAtMs - now);
    detail = BREAK_KIND_HINTS[phase.kind];
  } else if (phase.type === "warning") {
    label = `${BREAK_KIND_LABELS[phase.kind]} starting`;
    value = formatCountdown(phase.endsAtMs - now);
    detail = BREAK_KIND_HINTS[phase.kind];
  } else if (phase.type === "deferred") {
    label = `${BREAK_KIND_LABELS[phase.kind]} waiting`;
    value = "Held";
    detail = `Because ${phase.reason}`;
  } else if (view.next) {
    label = `Next ${BREAK_KIND_LABELS[view.next.kind].toLowerCase()}`;
    value = formatCountdown(view.next.atMs - now);
    detail = "Of active time — stepping away pauses the count";
  } else {
    label = "No breaks scheduled";
    value = "—";
    detail = "Turn on eye or long breaks below";
  }

  return (
    <div className="flex items-center gap-4 rounded-xl bg-well px-5 py-4">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Text variant="small" color="secondary" truncate>
          {label}
        </Text>
        <Text variant="heading1" className="tabular-nums" truncate>
          {value}
        </Text>
        <Text variant="small" color="tertiary" truncate>
          {detail}
        </Text>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {view.pausedUntilMs !== null ? (
          <Button onClick={() => run({ type: "resumeBreaks" })}>Resume</Button>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button>Pause…</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {PAUSE_PRESETS.map((minutes) => (
                <DropdownMenuItem
                  key={minutes}
                  onSelect={() => run({ type: "pauseBreaks", minutes })}
                >
                  {pauseLabel(minutes)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {canPostpone ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button disabled={act.isPending}>Postpone…</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {POSTPONE_PRESETS.map((minutes) => (
                <DropdownMenuItem
                  key={minutes}
                  onSelect={() =>
                    act.mutate(breakCommands.change({ type: "postponeBreak", minutes }))
                  }
                >
                  {`${minutes} Minutes`}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {pending && view.canSkip ? (
          <Button
            disabled={act.isPending}
            onClick={() => act.mutate(breakCommands.change({ type: "skipBreak" }))}
          >
            Skip
          </Button>
        ) : null}
        {phase.type !== "onBreak" ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="accent">Take a Break</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {KINDS.map((kind) => (
                <DropdownMenuItem key={kind} onSelect={() => run({ type: "takeBreakNow", kind })}>
                  {`${BREAK_KIND_LABELS[kind]} Now`}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </div>
  );
}

function TimingRows({
  kind,
  view,
  run,
}: {
  kind: BreakKind;
  view: BreaksState;
  run: (edit: BreakEdit) => void;
}) {
  const timing = view.settings[kind];
  // A value set elsewhere (e.g. by the assistant) still shows in the menu.
  const every = [...new Set([...EVERY_OPTIONS[kind], timing.everyMinutes])].sort((a, b) => a - b);
  const durations = [...new Set([...DURATION_OPTIONS[kind], timing.durationSeconds])].sort(
    (a, b) => a - b,
  );

  return (
    <FieldGroup>
      <Field label={BREAK_KIND_LABELS[kind]} description={BREAK_KIND_HINTS[kind]}>
        <Switch
          aria-label={BREAK_KIND_LABELS[kind]}
          checked={timing.enabled}
          onCheckedChange={(enabled) => run({ type: "setBreakTiming", kind, enabled })}
        />
      </Field>
      {timing.enabled ? (
        <>
          <Field label="Every" description="Minutes of active time between breaks">
            <Select
              value={String(timing.everyMinutes)}
              onValueChange={(value) =>
                run({ type: "setBreakTiming", kind, everyMinutes: Number(value) })
              }
            >
              <SelectTrigger aria-label={`${BREAK_KIND_LABELS[kind]} every`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {every.map((minutes) => (
                  <SelectItem key={minutes} value={String(minutes)}>
                    {`${minutes} minutes`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {kind === "eye" ? (
            <Field
              label="Close in one click"
              description="Eye breaks can be dismissed whatever the skip mode; logged as skipped"
            >
              <Switch
                aria-label="Close eye breaks in one click"
                checked={view.settings.softEye}
                onCheckedChange={(enabled) => run({ type: "setSoftEye", enabled })}
              />
            </Field>
          ) : null}
          <Field label="Lasts">
            <Select
              value={String(timing.durationSeconds)}
              onValueChange={(value) =>
                run({ type: "setBreakTiming", kind, durationSeconds: Number(value) })
              }
            >
              <SelectTrigger aria-label={`${BREAK_KIND_LABELS[kind]} length`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {durations.map((seconds) => (
                  <SelectItem key={seconds} value={String(seconds)}>
                    {formatSeconds(seconds)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field
            label="Warn before"
            description="A notification before the break starts. Up to 300 seconds; 0 turns it off"
          >
            <NumberInput
              aria-label={`${BREAK_KIND_LABELS[kind]} warning`}
              className="w-32"
              unit="sec"
              min={0}
              max={300}
              value={view.settings.warnSeconds[kind]}
              onValueChange={(seconds) => run({ type: "setBreakWarning", kind, seconds: seconds ?? 0 })}
            />
          </Field>
        </>
      ) : null}
    </FieldGroup>
  );
}

function AwayAfterField({ view, run }: { view: BreaksState; run: (edit: BreakEdit) => void }) {
  const { awayAfterSeconds, eye } = view.settings;
  // Choices under the floor would be clamped back up, so they aren't offered.
  const floor = awayAfterFloor(eye.durationSeconds);
  const options = [...new Set([...AWAY_AFTER_OPTIONS, awayAfterSeconds])]
    .filter((seconds) => seconds >= floor)
    .sort((a, b) => a - b);

  return (
    <Field
      label="Stepped away after"
      description="No keyboard or mouse input this long pauses the count"
    >
      <Select
        value={String(awayAfterSeconds)}
        onValueChange={(value) => run({ type: "setAwayAfter", seconds: Number(value) })}
      >
        <SelectTrigger aria-label="Stepped away after">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((seconds) => (
            <SelectItem key={seconds} value={String(seconds)}>
              {formatAwayAfter(seconds)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

/** "90 seconds" reads better than formatSeconds' rounded "2 minutes". */
function formatAwayAfter(seconds: number): string {
  return seconds % 60 === 0 ? formatSeconds(seconds) : `${seconds} seconds`;
}

function DeferSwitch({
  signal,
  view,
  run,
}: {
  signal: DeferSignal;
  view: BreaksState;
  run: (edit: BreakEdit) => void;
}) {
  return (
    <Field label={DEFER_LABELS[signal].label} description={DEFER_LABELS[signal].description}>
      <Switch
        aria-label={DEFER_LABELS[signal].label}
        checked={view.settings.defer[signal]}
        onCheckedChange={(enabled) => run({ type: "setDeferSignal", signal, enabled })}
      />
    </Field>
  );
}

function InstructionsField({ value, onSave }: { value: string; onSave: (text: string) => void }) {
  const [draft, setDraft] = React.useState(value);
  React.useEffect(() => setDraft(value), [value]);
  const dirty = draft.trim() !== value.trim();

  return (
    <Field
      label="Instructions for the negotiator"
      description="How strict to be, what counts as a good reason."
      orientation="vertical"
    >
      <Textarea
        aria-label="Instructions for the negotiator"
        className="w-full"
        rows={3}
        placeholder="e.g. Let me finish a call, but never skip a long break before lunch."
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      {dirty ? (
        <div className="flex justify-end gap-2">
          <Button size="small" onClick={() => setDraft(value)}>
            Revert
          </Button>
          <Button size="small" onClick={() => onSave(draft)}>
            Save Instructions
          </Button>
        </div>
      ) : null}
    </Field>
  );
}

function RecordRow({ record }: { record: BreakRecord }) {
  const Icon = KIND_ICONS[record.kind];
  return (
    <List.Item item={record}>
      <List.ItemIcon>
        <SymbolTile size="row">
          <Icon />
        </SymbolTile>
      </List.ItemIcon>
      <List.ItemContent>
        <List.ItemTitle>{`${BREAK_KIND_LABELS[record.kind]} · ${OUTCOME_LABELS[record.outcome]}`}</List.ItemTitle>
        {record.detail ? <List.ItemDescription>{record.detail}</List.ItemDescription> : null}
      </List.ItemContent>
      <List.ItemAccessory>
        <Text variant="small" color="tertiary" className="tabular-nums">
          {formatClockTime(record.atMs)}
        </Text>
      </List.ItemAccessory>
    </List.Item>
  );
}

export function BreaksView() {
  const { data: view } = useBreaks();
  const now = useNow();
  const change = useCommand();
  const [editingHours, setEditingHours] = React.useState(false);
  const [pickingApp, setPickingApp] = React.useState(false);

  const run = (edit: BreakEdit) => change.mutate(breakCommands.change(edit));

  if (!view) {
    return (
      <ScrollArea className="h-full" title="Breaks">
        <div />
      </ScrollArea>
    );
  }

  const { settings } = view;
  const subtitle = !settings.enabled
    ? "Off"
    : view.pausedUntilMs !== null
      ? `Paused until ${formatClockTime(view.pausedUntilMs)}`
      : view.phase.type === "deferred"
        ? `Waiting — ${view.phase.reason}`
        : view.next
          ? `Next ${BREAK_KIND_LABELS[view.next.kind].toLowerCase()} in ${formatCountdown(view.next.atMs - now)}`
          : "No breaks scheduled";

  return (
    <ScrollArea
      className="h-full"
      title="Breaks"
      subtitle={subtitle}
      actions={
        <Switch
          aria-label="Breaks"
          checked={settings.enabled}
          onCheckedChange={(enabled) => run({ type: "setBreaksEnabled", enabled })}
        />
      }
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 pt-2 pb-8">
        {settings.enabled ? (
          <>
            <NowCard view={view} now={now} run={run} />
            <div className="grid grid-cols-4 gap-3">
              <StatTile label="Taken" value={view.today.taken} detail="Today" />
              <StatTile
                label="Stepped away"
                value={view.today.natural}
                detail="Counted as breaks"
              />
              <StatTile label="Postponed" value={view.today.postponed} detail="Today" />
              <StatTile label="Skipped" value={view.today.skipped} detail="Today" />
            </div>
          </>
        ) : (
          <div className="flex items-center gap-4 rounded-xl bg-well px-5 py-4">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Text variant="strong">Rest your eyes, stretch your legs</Text>
              <Text variant="small" color="secondary">
                Block List dims the screen for a short eye break and a longer stand-up break, and
                waits when you&rsquo;re watching something or in a call.
              </Text>
            </div>
            <Button
              variant="accent"
              onClick={() => run({ type: "setBreaksEnabled", enabled: true })}
            >
              Turn On Breaks
            </Button>
          </div>
        )}

        <ContentSection title="Schedule">
          <div className="flex flex-col gap-3">
            {KINDS.map((kind) => (
              <TimingRows key={kind} kind={kind} view={view} run={run} />
            ))}
            <FieldGroup>
              <Field label="Break hours" onClick={() => setEditingHours(true)}>
                <span className="flex min-w-0 items-center gap-1">
                  <Text color="secondary" truncate>
                    {settings.schedule.mode === "always"
                      ? "Any time"
                      : describeSchedule(settings.schedule)}
                  </Text>
                  <ChevronRight className="size-4 shrink-0 text-tertiary" />
                </span>
              </Field>
            </FieldGroup>
          </div>
        </ContentSection>

        <ContentSection title="Don’t interrupt me when…">
          <div className="flex flex-col gap-3">
            <FieldGroup>
              {SIGNALS.filter((signal) => signal !== "apps").map((signal) => (
                <DeferSwitch key={signal} signal={signal} view={view} run={run} />
              ))}
            </FieldGroup>

            <FieldGroup>
              <AwayAfterField view={view} run={run} />
            </FieldGroup>

            {/* The app switch owns its list, the way each break kind owns its rows. */}
            <FieldGroup>
              <DeferSwitch signal="apps" view={view} run={run} />
              {settings.defer.apps ? (
                <>
                  {settings.deferApps.map((app) => (
                    <Field
                      key={app.bundleId}
                      label={
                        <span className="flex min-w-0 items-center gap-2">
                          <RuleIcon
                            size="sidebar"
                            rule={{
                              id: app.bundleId,
                              kind: "app",
                              value: app.bundleId.toLowerCase(),
                            }}
                          />
                          <span className="truncate">{app.name}</span>
                        </span>
                      }
                    >
                      <Button
                        iconOnly
                        variant="transparent"
                        size="small"
                        aria-label={`Remove ${app.name}`}
                        onClick={() => run({ type: "removeDeferApp", app: app.bundleId })}
                      >
                        <X />
                      </Button>
                    </Field>
                  ))}
                  <Field
                    description={
                      settings.deferApps.length === 0
                        ? "No apps yet. Breaks wait while any app you add is the one in front."
                        : undefined
                    }
                  >
                    <Button size="small" onClick={() => setPickingApp(true)}>
                      Add App…
                    </Button>
                  </Field>
                </>
              ) : null}
            </FieldGroup>
          </div>
        </ContentSection>

        <ContentSection title="Getting out of a break">
          <FieldGroup>
            <Field label="When a break comes up" description={SKIP_MODE_HINTS[settings.skipMode]}>
              <Select
                value={settings.skipMode}
                onValueChange={(mode) => run({ type: "setSkipMode", mode: mode as SkipMode })}
              >
                <SelectTrigger aria-label="When a break comes up">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SKIP_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode} sublabel={SKIP_MODE_HINTS[mode]}>
                      {SKIP_MODE_LABELS[mode]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {settings.skipMode === "negotiate" ? (
              <InstructionsField
                value={settings.instructions}
                onSave={(instructions) => run({ type: "setBreakInstructions", instructions })}
              />
            ) : null}
            <Field
              label="Emergency exits"
              description={
                settings.emergency.perDay > 0
                  ? `End any break by typing “${EMERGENCY_PHRASE}”. ${view.emergencyLeft} left today.`
                  : "No way out of a break beyond what the mode allows"
              }
            >
              <Select
                value={String(settings.emergency.perDay)}
                onValueChange={(value) => run({ type: "setEmergencyExit", perDay: Number(value) })}
              >
                <SelectTrigger aria-label="Emergency exits">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EMERGENCY_PER_DAY_OPTIONS.map((count) => (
                    <SelectItem key={count} value={String(count)}>
                      {count === 0 ? "Off" : `${count} a Day`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {settings.emergency.perDay > 0 ? (
              <Field label="After an emergency exit" description="Breaks pause so you can finish">
                <Select
                  value={String(settings.emergency.pauseMinutes)}
                  onValueChange={(value) =>
                    run({ type: "setEmergencyExit", pauseMinutes: Number(value) })
                  }
                >
                  <SelectTrigger aria-label="After an emergency exit">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EMERGENCY_PAUSE_OPTIONS.map((minutes) => (
                      <SelectItem key={minutes} value={String(minutes)}>
                        {`Pause ${minutes} Minutes`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}
          </FieldGroup>
          <SectionNote>
            Pausing from the menu bar always works, whatever the mode — for when you&rsquo;re
            presenting.
          </SectionNote>
        </ContentSection>

        {view.recent.length > 0 ? (
          <ContentSection title="Today">
            <List.Root items={view.recent} getItemKey={(record) => `${record.atMs}-${record.kind}`}>
              {view.recent.map((record) => (
                <RecordRow key={`${record.atMs}-${record.kind}`} record={record} />
              ))}
            </List.Root>
          </ContentSection>
        ) : null}
      </div>

      {editingHours ? (
        <BreakHoursDialog
          schedule={settings.schedule}
          onClose={() => setEditingHours(false)}
          onSave={async (schedule) => {
            await change.mutateAsync(breakCommands.change({ type: "setBreakSchedule", schedule }));
          }}
        />
      ) : null}

      {pickingApp ? (
        <AppPickerDialog
          title="Wait While an App Is in Front"
          description="Breaks hold off while this app is the one you're using."
          actionVerb="Add"
          blockedIds={settings.deferApps.map((app) => app.bundleId.toLowerCase())}
          onClose={() => setPickingApp(false)}
          onPick={async (app) => {
            await change.mutateAsync(
              breakCommands.change({
                type: "setDeferApps",
                apps: [...settings.deferApps, { bundleId: app.bundleId, name: app.name }],
              }),
            );
            setPickingApp(false);
          }}
        />
      ) : null}
    </ScrollArea>
  );
}
