import { Plus } from "lucide-react";
import {
  Button,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
  TimeField,
  ToggleButton,
} from "@/ui/components";

import {
  DAY_INITIALS,
  DAY_NAMES,
  type Schedule,
  type ScheduleMode,
  type ScheduleWindow,
} from "../lib/blocklist";

function createWindow(): ScheduleWindow {
  return { id: crypto.randomUUID(), days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" };
}

/** A schedule that needs windows but has none usable can't be saved. */
export function isScheduleInvalid(schedule: Schedule): boolean {
  if (schedule.mode === "always") return false;
  return !schedule.windows.some(
    (window) => window.days.length > 0 && window.start !== "" && window.end !== "",
  );
}

/** What gets saved: windows are dropped when the schedule doesn't use them. */
export function scheduleToSave(schedule: Schedule): Schedule {
  return { mode: schedule.mode, windows: schedule.mode === "always" ? [] : schedule.windows };
}

/**
 * Picks when something applies — always, during weekly windows, or outside
 * them — and edits the windows. Shared by List Options and Break Hours, so
 * both read the same way.
 */
export function ScheduleEditor({
  id,
  label,
  value,
  onChange,
  modeLabels,
  hints,
}: {
  id: string;
  label: string;
  value: Schedule;
  onChange: (schedule: Schedule) => void;
  modeLabels: Record<ScheduleMode, string>;
  hints: Record<ScheduleMode, string>;
}) {
  const { mode, windows } = value;
  const setWindows = (next: ScheduleWindow[]) => onChange({ mode, windows: next });

  const updateWindow = (windowId: string, patch: Partial<ScheduleWindow>) => {
    setWindows(windows.map((window) => (window.id === windowId ? { ...window, ...patch } : window)));
  };

  const toggleDay = (windowId: string, day: number, pressed: boolean) => {
    setWindows(
      windows.map((window) => {
        if (window.id !== windowId) return window;
        const days = pressed
          ? [...new Set([...window.days, day])].sort((a, b) => a - b)
          : window.days.filter((entry) => entry !== day);
        return { ...window, days };
      }),
    );
  };

  return (
    <>
      <FieldGroup>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            <FieldDescription>{hints[mode]}</FieldDescription>
          </FieldContent>
          <Select
            value={mode}
            onValueChange={(next) =>
              onChange({
                mode: next as ScheduleMode,
                // Choosing set hours with none yet starts from a sensible window.
                windows: next !== "always" && windows.length === 0 ? [createWindow()] : windows,
              })
            }
          >
            <SelectTrigger id={id}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(modeLabels) as ScheduleMode[]).map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {modeLabels[entry]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </FieldGroup>

      {mode !== "always" ? (
        <>
          {windows.map((window) => {
            const overnight = window.end !== "" && window.end <= window.start;
            return (
              <FieldGroup key={window.id}>
                <Field label="Days">
                  <div className="flex items-center gap-1">
                    {DAY_INITIALS.map((initial, day) => (
                      <ToggleButton
                        key={day}
                        size="small"
                        radius="rounded"
                        aria-label={DAY_NAMES[day]}
                        pressed={window.days.includes(day)}
                        onPressedChange={(pressed) => toggleDay(window.id, day, pressed)}
                      >
                        {initial}
                      </ToggleButton>
                    ))}
                  </div>
                </Field>
                <Field label="Hours" description={overnight ? "Ends the next day" : undefined}>
                  <div className="flex items-center gap-2">
                    <TimeField
                      size="small"
                      aria-label="Start time"
                      value={window.start}
                      onValueChange={(next) => updateWindow(window.id, { start: next })}
                    />
                    <Text variant="small" color="secondary">
                      to
                    </Text>
                    <TimeField
                      size="small"
                      aria-label="End time"
                      value={window.end}
                      onValueChange={(next) => updateWindow(window.id, { end: next })}
                    />
                  </div>
                </Field>
                <Field>
                  <Button
                    size="small"
                    variant="transparent"
                    onClick={() => setWindows(windows.filter((entry) => entry.id !== window.id))}
                  >
                    Remove
                  </Button>
                </Field>
              </FieldGroup>
            );
          })}

          {isScheduleInvalid(value) ? (
            <Text variant="small" color="orange" align="center">
              Add a time window with at least one day to save.
            </Text>
          ) : null}

          <Button
            size="small"
            className="self-center"
            onClick={() => setWindows([...windows, createWindow()])}
          >
            <Plus />
            Add Time Window
          </Button>
        </>
      ) : null}
    </>
  );
}
