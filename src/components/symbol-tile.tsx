import * as React from "react";

import { cn } from "@/ui/utils";

export type TileTone = "neutral" | "red" | "blue" | "purple" | "orange";

const TONES: Record<TileTone, string> = {
  neutral: "bg-control-subtle text-secondary",
  red: "bg-support-red-10 text-support-red",
  blue: "bg-support-blue-10 text-support-blue",
  orange: "bg-support-orange-10 text-support-orange",
  purple: "bg-support-purple-10 text-support-purple",
};

/**
 * `row` fills a list row's 32 pt icon slot with a rounded tile, the way
 * System Settings draws its symbols; `sidebar` is the bare 16 pt glyph.
 */
export type IconSize = "row" | "sidebar";

export function SymbolTile({
  size,
  tone = "neutral",
  children,
}: {
  size: IconSize;
  tone?: TileTone;
  children: React.ReactNode;
}) {
  if (size === "sidebar") return <>{children}</>;
  return (
    <span
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-lg [&_svg]:size-4",
        TONES[tone],
      )}
    >
      {children}
    </span>
  );
}
