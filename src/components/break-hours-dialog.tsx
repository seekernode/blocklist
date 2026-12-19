import * as React from "react";

import { Dialog } from "@/ui/components";

import type { Schedule, ScheduleMode } from "../lib/blocklist";
import { isScheduleInvalid, ScheduleEditor, scheduleToSave } from "./schedule-editor";

const MODE_LABELS: Record<ScheduleMode, string> = {
  always: "Any time",
  during: "Only during set hours",
  outside: "Except during set hours",
};

const HINTS: Record<ScheduleMode, string> = {
  always: "Breaks come whenever you're working.",
  during: "Breaks only come inside these windows.",
  outside: "No breaks inside these windows.",
};

/** When breaks run. Mounted only while open, so it starts from what's saved. */
export function BreakHoursDialog({
  schedule,
  onClose,
  onSave,
}: {
  schedule: Schedule;
  onClose: () => void;
  onSave: (schedule: Schedule) => Promise<unknown>;
}) {
  const [draft, setDraft] = React.useState<Schedule>(schedule);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Break Hours"
      description="Outside these hours nothing is counted and no break comes."
      size="large"
      confirmLabel="Save"
      confirmDisabled={isScheduleInvalid(draft)}
      onConfirm={async () => {
        await onSave(scheduleToSave(draft));
      }}
    >
      <div className="flex flex-col gap-4">
        <ScheduleEditor
          id="break-hours-mode"
          label="Breaks run"
          value={draft}
          onChange={setDraft}
          modeLabels={MODE_LABELS}
          hints={HINTS}
        />
      </div>
    </Dialog>
  );
}
