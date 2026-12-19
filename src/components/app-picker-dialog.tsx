import * as React from "react";

import { getFileIconUrl } from "@/ui/utils";
import { Dialog, EmptyState, Input, List } from "@/ui/components";

import { useInstalledApps, type InstalledApp } from "../lib/installed-apps";

interface AppPickerDialogProps {
  /** Bundle ids already on the list, lowercased as rules store them. */
  blockedIds: string[];
  onClose: () => void;
  onPick: (app: InstalledApp) => Promise<unknown>;
  /** Set when swapping an app already on the list for another. */
  replacing?: string;
  /** For pickers that aren't about blocking, like the apps breaks wait for. */
  title?: string;
  description?: string;
  actionVerb?: string;
}

/**
 * Lists installed apps so a rule can be added by name rather than by typing a
 * bundle identifier. Icons load lazily from the runtime's cached icon URLs, so
 * only the rows on screen are ever drawn.
 */
export function AppPickerDialog({
  blockedIds,
  onClose,
  onPick,
  replacing,
  title,
  description,
  actionVerb = "Add",
}: AppPickerDialogProps) {
  const [query, setQuery] = React.useState("");
  const [selected, setSelected] = React.useState<InstalledApp | null>(null);

  const { data, isPending } = useInstalledApps();

  const blocked = new Set(blockedIds);
  const isBlocked = (app: InstalledApp) => blocked.has(app.bundleId.toLowerCase());

  const apps = data ?? [];
  const needle = query.trim().toLowerCase();
  const matches =
    needle.length === 0
      ? apps
      : apps.filter(
          (app) =>
            app.name.toLowerCase().includes(needle) || app.bundleId.toLowerCase().includes(needle),
        );

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={replacing ? `Replace ${replacing}` : (title ?? "Add an App")}
      description={
        replacing
          ? "Choose the app to block instead. It keeps this rule's place in the list."
          : (description ?? "Opening it will hide it and show your block screen.")
      }
      size="large"
      confirmLabel={(() => {
        const verb = replacing ? "Use" : actionVerb;
        return selected ? `${verb} ${selected.name}` : verb;
      })()}
      confirmDisabled={selected === null || isBlocked(selected)}
      onConfirm={async () => {
        if (selected) await onPick(selected);
      }}
    >
      <div className="flex flex-col gap-3">
        <Input
          autoFocus
          aria-label="Search apps"
          placeholder="Search apps"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />

        <div className="h-80 overflow-y-auto rounded-xl bg-well p-1">
          {isPending ? (
            <div className="flex flex-col gap-1 p-1">
              {[0, 1, 2, 3, 4, 5].map((row) => (
                <div key={row} className="h-12 rounded-lg bg-control-subtle" />
              ))}
            </div>
          ) : matches.length === 0 ? (
            <EmptyState
              placement="center"
              title="No apps found"
              description={
                apps.length === 0 ? "Couldn't read your Applications folders." : "Try another name."
              }
            />
          ) : (
            <List.Root
              items={matches}
              getItemKey={(app) => app.bundleId}
              selectedItem={selected}
              onSelectedItemChange={setSelected}
            >
              {matches.map((app) => (
                <List.Item
                  key={app.bundleId}
                  item={app}
                  className={isBlocked(app) ? "opacity-50" : undefined}
                >
                  <List.ItemIcon
                    src={getFileIconUrl(app.path, { size: 32 })}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    onContextMenu={(event: React.MouseEvent) => event.preventDefault()}
                  />
                  <List.ItemContent>
                    <List.ItemTitle>{app.name}</List.ItemTitle>
                    <List.ItemDescription>
                      {isBlocked(app) ? "Already on this list" : app.bundleId}
                    </List.ItemDescription>
                  </List.ItemContent>
                </List.Item>
              ))}
            </List.Root>
          )}
        </div>
      </div>
    </Dialog>
  );
}
