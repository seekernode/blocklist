import { ShieldBan, X } from "lucide-react";
import { Button, Text } from "@/ui/components";

import { formatCountdown, useNow } from "../lib/blocklist";

/** Set by the app before the page loads (`windows::open_heads_up`). */
interface HeadsUpData {
  names: string[];
  startsAtMs: number;
}

declare global {
  interface Window {
    __HEADS_UP__?: HeadsUpData;
  }
}

/** "Social", "Social and News", "Social, News and Work". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "A list";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function close() {
  void window.blocklist.ipc.invoke("window:closeHeadsUp");
}

/** Granola-style corner reminder before a scheduled block; one click closes it. */
export function HeadsUp() {
  const now = useNow();
  const data = window.__HEADS_UP__ ?? { names: ["Preview"], startsAtMs: Date.now() + 5 * 60_000 };
  const left = data.startsAtMs - now;

  return (
    <div className="h-screen p-1">
      <div className="flex h-full select-none items-center gap-3 rounded-2xl border border-separator bg-popover px-4 shadow-lg">
        <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent text-white">
          <ShieldBan className="size-5" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <Text variant="strong" truncate>
            {joinNames(data.names)} starts blocking
          </Text>
          <Text variant="small" color="secondary" className="tabular-nums">
            {left > 0 ? `in ${formatCountdown(left)}. Time to wrap up.` : "Now."}
          </Text>
        </div>
        <Button variant="transparent" size="regular" iconOnly aria-label="Dismiss" onClick={close}>
          <X className="size-4" />
        </Button>
      </div>
    </div>
  );
}
