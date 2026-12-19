import * as React from "react";

import { Dialog, Field, FieldGroup, Input } from "@/ui/components";

import type { InterventionMode } from "../lib/blocklist";
import { ModeField } from "./mode-field";

/** Mounted only while open, so every new list starts from a clean form. */
export function NewListDialog({
  defaultMode,
  onClose,
  onCreate,
}: {
  defaultMode: InterventionMode;
  onClose: () => void;
  onCreate: (name: string, mode: InterventionMode) => Promise<unknown>;
}) {
  const [name, setName] = React.useState("");
  const [mode, setMode] = React.useState<InterventionMode>(defaultMode);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="New Block List"
      description="Group the sites and apps you want out of the way. You can add them next."
      size="large"
      confirmLabel="Create"
      confirmDisabled={name.trim().length === 0}
      onConfirm={async () => {
        await onCreate(name.trim(), mode);
      }}
    >
      <FieldGroup>
        <Field label="Name">
          <Input
            autoFocus
            aria-label="Name"
            className="w-56"
            placeholder="Focus time"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <ModeField id="new-list-mode" value={mode} onValueChange={setMode} />
      </FieldGroup>
    </Dialog>
  );
}
