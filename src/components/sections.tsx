import * as React from "react";

import { Text } from "@/ui/components";
import { cn } from "@/ui/utils";

/** A titled, recessed group of rows — the shape Screen Time uses throughout. */
export function ContentSection({
  title,
  accessory,
  children,
}: {
  title: React.ReactNode;
  accessory?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex min-h-6 items-center justify-between gap-2 px-2">
        <Text as="h2" variant="strong">
          {title}
        </Text>
        {accessory}
      </div>
      <div className="rounded-xl bg-well p-1">{children}</div>
    </section>
  );
}

/** A line of text for a section with nothing in it. */
export function SectionNote({ children }: { children: React.ReactNode }) {
  return (
    <Text as="p" color="tertiary" className="px-3 py-2.5">
      {children}
    </Text>
  );
}

export function StatTile({
  label,
  value,
  detail,
}: {
  label: string;
  value: React.ReactNode;
  detail?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-xl bg-well px-4 py-3">
      <Text variant="small" color="secondary" truncate>
        {label}
      </Text>
      <Text variant="heading1" className="tabular-nums" truncate>
        {value}
      </Text>
      {detail ? (
        <Text variant="small" color="tertiary" className="tabular-nums" truncate>
          {detail}
        </Text>
      ) : null}
    </div>
  );
}

/** Minutes a list has unlocked today, against its daily budget when it has one. */
export function UsageMeter({ used, budget }: { used: number; budget: number }) {
  const ratio = budget > 0 ? Math.min(1, used / budget) : 0;

  return (
    <div className="flex shrink-0 items-center gap-2">
      <Text variant="small" color="tertiary" className="tabular-nums">
        {budget > 0 ? `${used} of ${budget} min` : `${used} min`}
      </Text>
      {budget > 0 ? (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={budget}
          aria-valuenow={Math.min(used, budget)}
          className="h-1 w-14 overflow-hidden rounded-full bg-control"
        >
          <div
            className={cn("h-full rounded-full", ratio >= 1 ? "bg-support-red" : "bg-accent")}
            style={{ width: `${ratio * 100}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}
