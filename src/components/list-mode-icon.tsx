import { MessagesSquare, PenLine, ShieldBan, Zap, type LucideIcon } from "lucide-react";
import { cn } from "@/ui/utils";

import type { InterventionMode } from "../lib/blocklist";
import { SymbolTile, type IconSize, type TileTone } from "./symbol-tile";

const MODE_ICONS: Record<InterventionMode, LucideIcon> = {
  block: ShieldBan,
  reason: PenLine,
  negotiate: MessagesSquare,
  aiCheck: Zap,
};

const MODE_TONES: Record<InterventionMode, TileTone> = {
  block: "red",
  reason: "blue",
  negotiate: "purple",
  aiCheck: "orange",
};

/** The sidebar draws the bare glyph, so the colour goes on the glyph itself. */
const GLYPH_COLORS: Record<InterventionMode, string> = {
  block: "text-support-red",
  reason: "text-support-blue",
  negotiate: "text-support-purple",
  aiCheck: "text-support-orange",
};

/** A list is drawn by what happens when you hit it; `dimmed` when it is off. */
export function ListModeIcon({
  mode,
  size = "row",
  dimmed = false,
}: {
  mode: InterventionMode;
  size?: IconSize;
  dimmed?: boolean;
}) {
  const Icon = MODE_ICONS[mode];

  if (size === "sidebar") {
    return <Icon className={cn(GLYPH_COLORS[mode], dimmed && "opacity-40")} />;
  }
  return (
    <SymbolTile size={size} tone={MODE_TONES[mode]}>
      <Icon />
    </SymbolTile>
  );
}
