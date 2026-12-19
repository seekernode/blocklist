import * as React from "react";

import { useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { Eye, History, Hourglass, Plus, Settings, Sparkles } from "lucide-react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Sidebar,
  SidebarFooter,
  SidebarList,
  SidebarListGroup,
  SidebarListItem,
  Switch,
  Text,
} from "@/ui/components";

import {
  LIST_STATUS_LABELS,
  describeRuleCount,
  formatCountdown,
  formatDuration,
  listStatus,
  useBlocklist,
  useNow,
  type BlockList,
  type InterventionMode,
} from "../lib/blocklist";
import { useBreaks, type BreaksView } from "../lib/breaks";
import { listCommands, settingCommands, useCommand } from "../lib/commands";
import { describeGrantTarget } from "./grant-row";
import { ListModeIcon } from "./list-mode-icon";
import { NewListDialog } from "./new-list-dialog";
import { Dot, type DotTone } from "./status-dot";
import { GrantIcon } from "./target-icon";

const PAUSE_PRESETS = [5, 15, 30, 60];

const DESTINATIONS = [
  { to: "/", title: "Today", icon: Hourglass },
  { to: "/assistant", title: "Assistant", icon: Sparkles },
  { to: "/history", title: "History", icon: History },
  { to: "/breaks", title: "Breaks", icon: Eye },
] as const;

/** The Breaks row's countdown, like an Unlocked row's time left. */
function breakAccessory(view: BreaksView | undefined, now: number): string | undefined {
  if (!view?.settings.enabled) return undefined;
  if (view.pausedUntilMs !== null) return "Paused";
  const phase = view.phase;
  if (phase.type === "onBreak") return "Now";
  if (phase.type === "deferred") return "Waiting";
  if (phase.type === "warning") return formatCountdown(phase.endsAtMs - now);
  return view.next ? formatCountdown(view.next.atMs - now) : undefined;
}

function describeListRow(list: BlockList): string {
  return `${LIST_STATUS_LABELS[listStatus(list)]} · ${describeRuleCount(list.rules.length)}`;
}

export function BlockListsSidebar() {
  const navigate = useNavigate();
  const params = useParams({ strict: false });
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { data } = useBlocklist();
  const { data: breaks } = useBreaks();
  const now = useNow();

  const createList = useCommand();
  const setEnabled = useCommand();
  const pause = useCommand();
  const resume = useCommand();

  const [isCreating, setIsCreating] = React.useState(false);

  const lists = data?.lists ?? [];
  const blockingUnavailable = data?.proxyError != null;

  // The backend only refreshes this list periodically, so drop a pass the
  // moment its countdown reaches zero instead of leaving it at 0:00.
  const grants = (data?.activeGrants ?? []).filter((grant) => grant.expiresAt > now);
  const globalPause = grants.find((grant) => grant.kind === "global") ?? null;
  const sitePasses = grants.filter((grant) => grant.kind !== "global");

  // Most urgent state first; the detail line explains it.
  const status: { tone: DotTone; title: string; detail: string } = blockingUnavailable
    ? { tone: "red", title: "Not blocking", detail: "The block screen couldn’t start" }
    : data?.automationError
      ? { tone: "orange", title: "Needs permission", detail: "Some browsers can’t be watched" }
      : globalPause
        ? {
            tone: "orange",
            title: "Paused",
            detail: `${formatCountdown(globalPause.expiresAt - now)} left`,
          }
        : !data?.enabled
          ? { tone: "gray", title: "Off", detail: "Everything loads normally" }
          : {
              tone: "green",
              title: "Blocking",
              detail:
                sitePasses.length > 0
                  ? `${sitePasses.length} unlocked right now`
                  : "Watching browsers and apps",
            };

  const handleCreate = async (name: string, mode: InterventionMode) => {
    const result = await createList.mutateAsync(listCommands.create(name, mode));
    if (result.listId) {
      void navigate({ to: "/list/$listId", params: { listId: result.listId } });
    }
  };

  return (
    <Sidebar
      actions={
        <>
          <Button iconOnly aria-label="New list" onClick={() => setIsCreating(true)}>
            <Plus />
          </Button>
          <Button
            iconOnly
            aria-label="Settings"
            onClick={() => void window.blocklist.ipc.invoke("window:openSettings")}
          >
            <Settings />
          </Button>
        </>
      }
      footer={
        <SidebarFooter>
          <div className="flex w-full flex-col gap-3 rounded-xl bg-well p-3">
            <div className="flex items-start gap-2">
              <Dot tone={status.tone} className="mt-1.5" />
              <div className="flex min-w-0 flex-1 flex-col">
                <Text variant="strong">{setEnabled.isPending ? "Updating…" : status.title}</Text>
                <Text variant="small" color="tertiary" className="tabular-nums">
                  {status.detail}
                </Text>
              </div>
              <Switch
                aria-label="Blocking"
                className="shrink-0"
                checked={data?.enabled ?? false}
                disabled={setEnabled.isPending || blockingUnavailable}
                onCheckedChange={(enabled) =>
                  setEnabled.mutate(settingCommands.change({ type: "setBlocking", enabled }))
                }
              />
            </div>

            {globalPause ? (
              <Button
                size="small"
                className="w-full"
                disabled={resume.isPending}
                onClick={() => resume.mutate(settingCommands.change({ type: "resumeBlocking" }))}
              >
                Resume Now
              </Button>
            ) : (
              <DropdownMenu disabled={!data?.enabled || pause.isPending}>
                <DropdownMenuTrigger asChild>
                  <Button size="small" className="w-full" disabled={!data?.enabled}>
                    Pause…
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top">
                  {PAUSE_PRESETS.map((minutes) => (
                    <DropdownMenuItem
                      key={minutes}
                      onSelect={() =>
                        pause.mutate(settingCommands.change({ type: "pauseAll", minutes }))
                      }
                    >
                      {`For ${formatDuration(minutes)}`}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </SidebarFooter>
      }
    >
      <SidebarList>
        {DESTINATIONS.map(({ to, title, icon: Icon }) => (
          <SidebarListItem
            key={to}
            icon={<Icon />}
            title={title}
            accessory={to === "/breaks" ? breakAccessory(breaks, now) : undefined}
            selected={pathname === to}
            onClick={() => void navigate({ to })}
          />
        ))}

        <SidebarListGroup title="Lists">
          {lists.length === 0 ? (
            <EmptyState placement="inline" description="No lists yet" />
          ) : (
            lists.map((list) => (
              <SidebarListItem
                key={list.id}
                icon={
                  <ListModeIcon
                    mode={list.interventionMode}
                    size="sidebar"
                    dimmed={listStatus(list) === "off"}
                  />
                }
                title={list.name}
                subtitle={describeListRow(list)}
                selected={params.listId === list.id}
                onClick={() => void navigate({ to: "/list/$listId", params: { listId: list.id } })}
              />
            ))
          )}
        </SidebarListGroup>

        {/*
          Live passes are time-sensitive, so they stay visible from every
          screen; Today has the Relock buttons. A global pause is left out:
          the status card already owns it, with Resume.
        */}
        {sitePasses.length > 0 ? (
          <SidebarListGroup title="Unlocked now">
            {sitePasses.map((grant) => (
              <SidebarListItem
                key={grant.id}
                icon={<GrantIcon grant={grant} size="sidebar" />}
                title={describeGrantTarget(grant)}
                accessory={formatCountdown(grant.expiresAt - now)}
                onClick={() => void navigate({ to: "/" })}
              />
            ))}
          </SidebarListGroup>
        ) : null}
      </SidebarList>

      {isCreating ? (
        <NewListDialog
          defaultMode={data?.policy.defaultMode ?? "block"}
          onClose={() => setIsCreating(false)}
          onCreate={handleCreate}
        />
      ) : null}
    </Sidebar>
  );
}
