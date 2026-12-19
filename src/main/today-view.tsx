import { useNavigate } from "@tanstack/react-router";
import { List, ScrollArea } from "@/ui/components";

import { BlockingAlerts } from "../components/blocking-alerts";
import { GrantRow } from "../components/grant-row";
import { ListModeIcon } from "../components/list-mode-icon";
import { ContentSection, SectionNote, StatTile, UsageMeter } from "../components/sections";
import { StatusDot } from "../components/status-dot";
import {
  dailyBudget,
  describeListDetails,
  formatCountdown,
  formatDuration,
  listMinutesToday,
  listStatus,
  mergeGrants,
  startOfDay,
  useBlocklist,
  useGrantHistory,
  useNow,
} from "../lib/blocklist";
import { useBreaks, type BreaksView } from "../lib/breaks";
import { passCommands, useCommand } from "../lib/commands";

function nextBreakValue(view: BreaksView, now: number): string {
  if (view.pausedUntilMs !== null) return "Paused";
  if (view.phase.type === "onBreak") return "Now";
  if (view.phase.type === "deferred") return "Waiting";
  return view.next ? formatCountdown(view.next.atMs - now) : "—";
}

/** The landing screen: what is being blocked, what is open, and what today cost. */
export function TodayView() {
  const navigate = useNavigate();
  const { data } = useBlocklist();
  const { data: history } = useGrantHistory();
  const { data: breaks } = useBreaks();
  const relock = useCommand();
  const now = useNow();

  const since = startOfDay(now);
  const all = mergeGrants(history ?? [], data?.activeGrants ?? []);
  const today = all.filter((grant) => grant.startedAt >= since);
  const live = today.filter((grant) => grant.expiresAt > now);
  const earlier = today.filter((grant) => grant.expiresAt <= now);

  const lists = data?.lists ?? [];
  const enforcing = lists.filter((list) => listStatus(list) === "active").length;
  const globalPause = live.find((grant) => grant.kind === "global") ?? null;
  const passCount = today.filter((grant) => grant.kind !== "global").length;
  // Companions ran alongside another pass, so their time is already counted.
  const minutesGranted = today
    .filter((grant) => !grant.companion)
    .reduce((sum, grant) => sum + grant.minutes, 0);

  const blocking = !data
    ? { value: "–", detail: undefined }
    : !data.enabled
      ? { value: "Off", detail: "Everything loads normally" }
      : globalPause
        ? { value: "Paused", detail: `${formatCountdown(globalPause.expiresAt - now)} left` }
        : {
            value: String(enforcing),
            detail: enforcing === 1 ? "list enforcing now" : "lists enforcing now",
          };

  const date = new Date(now).toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

  return (
    <ScrollArea className="h-full" title="Today" subtitle={date}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 pt-2 pb-8">
        <BlockingAlerts />

        <div
          className={breaks?.settings.enabled ? "grid grid-cols-4 gap-3" : "grid grid-cols-3 gap-3"}
        >
          <StatTile label="Blocking" value={blocking.value} detail={blocking.detail} />
          <StatTile
            label="Passes today"
            value={passCount}
            detail={passCount === 0 ? "Nothing unlocked" : "Sites and apps"}
          />
          <StatTile
            label="Time unlocked"
            value={formatDuration(minutesGranted)}
            detail="Granted today"
          />
          {breaks?.settings.enabled ? (
            <StatTile
              label="Next break"
              value={nextBreakValue(breaks, now)}
              detail={`${breaks.today.taken + breaks.today.natural} taken today`}
            />
          ) : null}
        </div>

        {live.length > 0 ? (
          <ContentSection title="Unlocked now">
            <List.Root items={live} getItemKey={(grant) => grant.id}>
              {live.map((grant) => (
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

        <ContentSection title="Lists">
          {lists.length === 0 ? (
            <SectionNote>No lists yet. Create one with the + button in the sidebar.</SectionNote>
          ) : (
            <List.Root items={lists} getItemKey={(list) => list.id}>
              {lists.map((list) => (
                <List.Item
                  key={list.id}
                  item={list}
                  onClick={() =>
                    void navigate({ to: "/list/$listId", params: { listId: list.id } })
                  }
                >
                  <List.ItemIcon>
                    <ListModeIcon mode={list.interventionMode} />
                  </List.ItemIcon>
                  <List.ItemContent>
                    <List.ItemTitle>{list.name}</List.ItemTitle>
                    <List.ItemDescription>
                      <span className="inline-flex items-center gap-1.5">
                        <StatusDot status={listStatus(list)} />
                        {describeListDetails(list)}
                      </span>
                    </List.ItemDescription>
                  </List.ItemContent>
                  {/* A hard block never grants time, so it has no budget to show. */}
                  {list.interventionMode !== "block" && data ? (
                    <List.ItemAccessory>
                      <UsageMeter
                        used={listMinutesToday(all, list.id, since)}
                        budget={dailyBudget(list, data.policy)}
                      />
                    </List.ItemAccessory>
                  ) : null}
                </List.Item>
              ))}
            </List.Root>
          )}
        </ContentSection>

        <ContentSection title={live.length > 0 ? "Earlier today" : "Passes today"}>
          {earlier.length === 0 ? (
            <SectionNote>
              {live.length > 0
                ? "Nothing else unlocked today."
                : "You haven’t unlocked anything today."}
            </SectionNote>
          ) : (
            <List.Root items={earlier} getItemKey={(grant) => grant.id}>
              {earlier.map((grant) => (
                <GrantRow key={grant.id} grant={grant} now={now} />
              ))}
            </List.Root>
          )}
        </ContentSection>
      </div>
    </ScrollArea>
  );
}
