import { EmptyState, List, ScrollArea } from "@/ui/components";

import { GrantRow } from "../components/grant-row";
import { ContentSection } from "../components/sections";
import {
  startOfDay,
  useBlocklist,
  useGrantHistory,
  useNow,
  type Grant,
} from "../lib/blocklist";
import { passCommands, useCommand } from "../lib/commands";

function dayTitle(dayStart: number, now: number): string {
  const today = startOfDay(now);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);

  if (dayStart === today) return "Today";
  if (dayStart === yesterday.getTime()) return "Yesterday";
  return new Date(dayStart).toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

/** Newest day first, keeping each day's passes newest first. */
function groupByDay(grants: Grant[]): { day: number; grants: Grant[] }[] {
  const days: { day: number; grants: Grant[] }[] = [];
  for (const grant of grants) {
    const day = startOfDay(grant.startedAt);
    const last = days[days.length - 1];
    if (last && last.day === day) last.grants.push(grant);
    else days.push({ day, grants: [grant] });
  }
  return days;
}

export function HistoryView() {
  const { data } = useBlocklist();
  const { data: history, isPending } = useGrantHistory();
  const relock = useCommand();
  const now = useNow();

  const active = (data?.activeGrants ?? []).filter((grant) => grant.expiresAt > now);
  const activeIds = new Set(active.map((grant) => grant.id));
  const past = (history ?? []).filter((grant) => !activeIds.has(grant.id));
  const days = groupByDay(past);

  return (
    <ScrollArea
      className="h-full"
      title="History"
      subtitle={
        active.length > 0 ? `${active.length} running now` : "Every pass you took, and why"
      }
    >
      {isPending ? (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-5 pt-2">
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-13 rounded-xl bg-control-subtle" />
          ))}
        </div>
      ) : past.length === 0 && active.length === 0 ? (
        <EmptyState
          placement="viewport"
          title="Nothing yet"
          description="Passes you take show up here, with the reason you gave at the time."
        />
      ) : (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 pt-2 pb-8">
          {active.length > 0 ? (
            <ContentSection title="Unlocked now">
              <List.Root items={active} getItemKey={(grant) => grant.id}>
                {active.map((grant) => (
                  <GrantRow
                    key={grant.id}
                    grant={grant}
                    now={now}
                    relocking={relock.isPending}
                    onRelock={(target) => relock.mutate(passCommands.relock(target.id))}
                  />
                ))}
              </List.Root>
            </ContentSection>
          ) : null}

          {days.map(({ day, grants }) => (
            <ContentSection key={day} title={dayTitle(day, now)}>
              <List.Root items={grants} getItemKey={(grant) => grant.id}>
                {grants.map((grant) => (
                  <GrantRow key={grant.id} grant={grant} now={now} />
                ))}
              </List.Root>
            </ContentSection>
          ))}
        </div>
      )}
    </ScrollArea>
  );
}
