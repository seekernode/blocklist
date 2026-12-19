import { Badge, Button, List, Text } from "@/ui/components";

import {
  GRANT_SOURCE_LABELS,
  formatCountdown,
  formatClockTime,
  type Grant,
  type GrantSource,
} from "../lib/blocklist";
import { GrantIcon } from "./target-icon";

const SOURCE_COLORS: Record<GrantSource, "secondary" | "blue" | "purple"> = {
  pause: "secondary",
  reason: "blue",
  ai: "purple",
};

export function describeGrantTarget(grant: Grant): string {
  if (grant.kind === "global") return "Everything paused";
  if (grant.kind === "list") return `Everything in ${grant.label || "a list"}`;
  return grant.label || grant.target;
}

function describeGrant(grant: Grant, live: boolean): string {
  const reason = grant.reason.length > 0 ? `“${grant.reason}”` : null;
  if (live) return reason ?? `${grant.minutes} min`;
  return [formatClockTime(grant.startedAt), `${grant.minutes} min`, reason]
    .filter(Boolean)
    .join(" · ");
}

/**
 * One pass. While it runs it shows its countdown and a way to end it early;
 * afterwards, how it was earned. Must sit inside a `List.Root`.
 */
export function GrantRow({
  grant,
  now,
  onRelock,
  relocking = false,
}: {
  grant: Grant;
  now: number;
  onRelock?: (grant: Grant) => void;
  relocking?: boolean;
}) {
  const live = grant.expiresAt > now;

  return (
    <List.Item item={grant}>
      <List.ItemIcon>
        <GrantIcon grant={grant} />
      </List.ItemIcon>
      <List.ItemContent>
        <List.ItemTitle>{describeGrantTarget(grant)}</List.ItemTitle>
        <List.ItemDescription>{describeGrant(grant, live)}</List.ItemDescription>
      </List.ItemContent>
      <List.ItemAccessory>
        {live && onRelock ? (
          <div className="flex shrink-0 items-center gap-2">
            <Text variant="small" color="secondary" className="tabular-nums">
              {formatCountdown(grant.expiresAt - now)}
            </Text>
            <Button size="small" disabled={relocking} onClick={() => onRelock(grant)}>
              {grant.kind === "global" ? "Resume" : "Relock"}
            </Button>
          </div>
        ) : (
          <Badge color={SOURCE_COLORS[grant.source]}>{GRANT_SOURCE_LABELS[grant.source]}</Badge>
        )}
      </List.ItemAccessory>
    </List.Item>
  );
}
