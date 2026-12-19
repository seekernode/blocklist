import { cn } from "@/ui/utils";

import { LIST_STATUS_LABELS, type ListStatus } from "../lib/blocklist";

export type DotTone = "green" | "orange" | "red" | "gray";

const DOT_COLORS: Record<DotTone, string> = {
  green: "bg-support-green",
  orange: "bg-support-orange",
  red: "bg-support-red",
  gray: "bg-foreground-20",
};

const STATUS_TONES: Record<ListStatus, DotTone> = {
  active: "green",
  scheduled: "orange",
  off: "gray",
};

export function Dot({
  tone,
  label,
  className,
}: {
  tone: DotTone;
  label?: string;
  className?: string;
}) {
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("inline-block size-2 shrink-0 rounded-full", DOT_COLORS[tone], className)}
    />
  );
}

export function StatusDot({ status, className }: { status: ListStatus; className?: string }) {
  return (
    <Dot tone={STATUS_TONES[status]} label={LIST_STATUS_LABELS[status]} className={className} />
  );
}
