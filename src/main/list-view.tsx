import * as React from "react";

import { useNavigate, useParams } from "@tanstack/react-router";
import { ChevronRight, Pencil, SlidersHorizontal, X } from "lucide-react";
import {
  AlertDialog,
  Badge,
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Field,
  FieldGroup,
  Input,
  List,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Text,
  Toolbar,
  ToolbarRow,
} from "@/ui/components";

import { AppPickerDialog } from "../components/app-picker-dialog";
import { BlockingAlerts } from "../components/blocking-alerts";
import { ListOptionsDialog } from "../components/list-options-dialog";
import { ContentSection, SectionNote } from "../components/sections";
import { RuleEditDialog } from "../components/rule-edit-dialog";
import { Dot } from "../components/status-dot";
import { RuleIcon } from "../components/target-icon";
import { useAIProviders } from "../lib/ai-providers";
import {
  INTERVENTION_HINTS,
  INTERVENTION_LABELS,
  RULE_EFFECT_HINTS,
  RULE_EFFECT_LABELS,
  RULE_KIND_LABELS,
  dailyBudget,
  defaultLimits,
  describeListDetails,
  describeRuleCount,
  describeSchedule,
  inferRuleKind,
  listMinutesToday,
  mergeGrants,
  ruleHint,
  startOfDay,
  useBlocklist,
  useGrantHistory,
  type BlockRule,
  type RuleEffect,
} from "../lib/blocklist";
import { listCommands, useCommand } from "../lib/commands";
import type { InstalledApp } from "../lib/installed-apps";

const isAllowed = (rule: BlockRule) => rule.effect === "allow";

/** Blocked rules by kind, then every exception together, so “except…” reads as one group. */
const RULE_GROUPS: { title: string; matches: (rule: BlockRule) => boolean }[] = [
  { title: "Apps", matches: (rule) => rule.kind === "app" && !isAllowed(rule) },
  {
    title: "Websites",
    matches: (rule) => (rule.kind === "domain" || rule.kind === "url") && !isAllowed(rule),
  },
  { title: "Patterns", matches: (rule) => rule.kind === "pattern" && !isAllowed(rule) },
  { title: "Keywords", matches: (rule) => rule.kind === "text" && !isAllowed(rule) },
  { title: "Allowed", matches: isAllowed },
];

const EFFECTS: RuleEffect[] = ["block", "allow"];

function ruleTitle(rule: BlockRule): string {
  if (rule.kind === "text") return `“${rule.value}”`;
  if (rule.kind === "pattern" && rule.value === "*") return "All websites";
  return rule.label ?? rule.value;
}

function DisclosureValue({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1">
      <Text color="secondary" truncate>
        {children}
      </Text>
      <ChevronRight className="size-4 shrink-0 text-tertiary" />
    </span>
  );
}

export function ListView() {
  const { listId } = useParams({ from: "/list/$listId" });
  const navigate = useNavigate();
  const { data, isPending } = useBlocklist();
  const { data: history } = useGrantHistory();
  const { data: ai } = useAIProviders();

  const addRule = useCommand();
  const removeRule = useCommand();
  const updateRule = useCommand();
  const setListEnabled = useCommand();
  const updateList = useCommand();
  const deleteList = useCommand();

  const [draftValue, setDraftValue] = React.useState("");
  const [draftEffect, setDraftEffect] = React.useState<RuleEffect>("block");
  const [isDeleting, setIsDeleting] = React.useState(false);
  const [isEditingOptions, setIsEditingOptions] = React.useState(false);
  const [isPickingApp, setIsPickingApp] = React.useState(false);
  const [editingRule, setEditingRule] = React.useState<BlockRule | null>(null);

  const list = data?.lists.find((entry) => entry.id === listId) ?? null;

  // The list can disappear from under us when it is deleted in another window.
  React.useEffect(() => {
    if (!isPending && data && !list) void navigate({ to: "/", replace: true });
  }, [data, isPending, list, navigate]);

  if (!list || !data) {
    return (
      <ScrollArea className="h-full" title={isPending ? "" : "List not found"}>
        <div />
      </ScrollArea>
    );
  }

  const draftKind = inferRuleKind(draftValue);

  const handleAddRule = () => {
    const value = draftValue.trim();
    if (!draftKind || value.length === 0) return;
    addRule.mutate(listCommands.addRule(list.id, { kind: draftKind, value, effect: draftEffect }), {
      onSuccess: () => setDraftValue(""),
    });
  };

  const usedToday = listMinutesToday(
    mergeGrants(history ?? [], data.activeGrants),
    list.id,
    startOfDay(Date.now()),
  );
  const budget = dailyBudget(list, data.policy);
  const openOptions = () => setIsEditingOptions(true);
  // AI check without a decision model quietly falls back to negotiating; make that visible.
  const checkMissing =
    list.interventionMode === "aiCheck" && ai !== undefined && ai.aiCheck === null;
  const blockedAppIds = list.rules
    .filter((rule) => rule.kind === "app")
    .map((rule) => rule.value.toLowerCase());

  return (
    <ScrollArea
      className="h-full"
      title={list.name}
      subtitle={describeListDetails(list)}
      actions={
        <>
          <Switch
            aria-label={`Block everything in ${list.name}`}
            checked={list.enabled}
            onCheckedChange={(enabled) =>
              setListEnabled.mutate(listCommands.setEnabled(list.id, enabled))
            }
          />
          <Button iconOnly aria-label={`Options for ${list.name}`} onClick={openOptions}>
            <SlidersHorizontal />
          </Button>
        </>
      }
      footer={
        <Toolbar position="bottom" disableLayoutTransition className="no-drag">
          <ToolbarRow>
            <form
              className="flex w-full items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                handleAddRule();
              }}
            >
              <Select
                value={draftEffect}
                onValueChange={(next) => setDraftEffect(next as RuleEffect)}
              >
                <SelectTrigger aria-label="Block or allow" className="shrink-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EFFECTS.map((effect) => (
                    <SelectItem key={effect} value={effect} sublabel={RULE_EFFECT_HINTS[effect]}>
                      {RULE_EFFECT_LABELS[effect]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                className="min-w-0 flex-1"
                aria-label={`Website, page, keyword, or pattern to ${draftEffect}`}
                placeholder={
                  draftEffect === "allow"
                    ? "Allow an exception, like github.com"
                    : "Add a website, page, keyword, or pattern like *.reddit.com"
                }
                value={draftValue}
                onChange={(event) => setDraftValue(event.target.value)}
              />
              {draftKind ? <Badge className="shrink-0">{RULE_KIND_LABELS[draftKind]}</Badge> : null}
              {/* Apps can only be blocked: nothing blocks every app for an allow to override. */}
              <Button
                type="button"
                className="shrink-0"
                disabled={draftEffect === "allow"}
                onClick={() => setIsPickingApp(true)}
              >
                Add App…
              </Button>
              <Button
                type="submit"
                variant="accent"
                className="shrink-0"
                disabled={!draftKind || addRule.isPending}
              >
                Add
              </Button>
            </form>
          </ToolbarRow>
        </Toolbar>
      }
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 pt-2 pb-8">
        <BlockingAlerts />

        {/* Every row opens the one place a list is configured. */}
        <FieldGroup>
          <Field label="Schedule" onClick={openOptions}>
            <DisclosureValue>{describeSchedule(list.schedule)}</DisclosureValue>
          </Field>
          <Field
            label="When you open something"
            description={
              checkMissing
                ? "No decision provider is set up, so this list negotiates for now. Add one in Settings → AI."
                : INTERVENTION_HINTS[list.interventionMode]
            }
            onClick={openOptions}
          >
            <DisclosureValue>
              {checkMissing ? (
                <span className="flex items-center gap-1.5">
                  <Dot tone="orange" />
                  AI check · not set up
                </span>
              ) : (
                INTERVENTION_LABELS[list.interventionMode]
              )}
            </DisclosureValue>
          </Field>
          {list.interventionMode !== "block" ? (
            <Field label="Unlocked today" onClick={openOptions}>
              <DisclosureValue>
                {budget > 0 ? `${usedToday} of ${budget} min` : `${usedToday} min · no daily limit`}
              </DisclosureValue>
            </Field>
          ) : null}
        </FieldGroup>

        {list.rules.length === 0 ? (
          <ContentSection title="Blocked">
            <SectionNote>
              Nothing here yet. Type a website, a page, a word, or a pattern like *.reddit.com
              below, or add an app.
            </SectionNote>
          </ContentSection>
        ) : (
          RULE_GROUPS.map(({ title, matches }) => {
            const rules = list.rules.filter(matches);
            if (rules.length === 0) return null;
            return (
              <ContentSection
                key={title}
                title={title}
                accessory={
                  <Text variant="small" color="tertiary" className="tabular-nums">
                    {rules.length}
                  </Text>
                }
              >
                <List.Root items={rules} getItemKey={(rule) => rule.id}>
                  {rules.map((rule) => {
                    const title = ruleTitle(rule);
                    const remove = () =>
                      removeRule.mutate(listCommands.removeRule(list.id, rule.id));
                    const edit = () => setEditingRule(rule);
                    const editLabel = rule.kind === "app" ? "Replace App…" : "Edit…";
                    const allowed = isAllowed(rule);
                    const flip = () =>
                      updateRule.mutate(
                        listCommands.updateRule(list.id, rule.id, {
                          kind: rule.kind,
                          value: rule.value,
                          effect: allowed ? "block" : "allow",
                        }),
                      );
                    return (
                      <ContextMenu key={rule.id}>
                        <ContextMenuTrigger asChild>
                          <List.Item item={rule} onDoubleClick={edit}>
                            <List.ItemIcon>
                              <RuleIcon rule={rule} />
                            </List.ItemIcon>
                            <List.ItemContent>
                              <List.ItemTitle
                                className={
                                  rule.kind === "pattern" && rule.value !== "*"
                                    ? "font-mono"
                                    : undefined
                                }
                              >
                                {title}
                              </List.ItemTitle>
                              <List.ItemDescription>
                                {allowed
                                  ? `${RULE_KIND_LABELS[rule.kind]} · ${ruleHint(rule)}`
                                  : ruleHint(rule)}
                              </List.ItemDescription>
                            </List.ItemContent>
                            <List.ItemAccessory>
                              <Button
                                iconOnly
                                variant="transparent"
                                size="small"
                                aria-label={`Edit ${title}`}
                                onClick={edit}
                              >
                                <Pencil />
                              </Button>
                              <Button
                                iconOnly
                                variant="transparent"
                                size="small"
                                aria-label={`Remove ${title}`}
                                onClick={remove}
                              >
                                <X />
                              </Button>
                            </List.ItemAccessory>
                          </List.Item>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                          <ContextMenuItem icon="pencil" onSelect={edit}>
                            {editLabel}
                          </ContextMenuItem>
                          {rule.kind !== "app" ? (
                            <ContextMenuItem
                              icon={allowed ? "nosign" : "checkmark.circle"}
                              onSelect={flip}
                            >
                              {allowed ? "Block Instead" : "Allow Instead"}
                            </ContextMenuItem>
                          ) : null}
                          <ContextMenuSeparator />
                          <ContextMenuItem icon="trash" color="red" onSelect={remove}>
                            Remove
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    );
                  })}
                </List.Root>
              </ContentSection>
            );
          })
        )}
      </div>

      {editingRule?.kind === "app" ? (
        <AppPickerDialog
          replacing={editingRule.label ?? editingRule.value}
          blockedIds={blockedAppIds}
          onClose={() => setEditingRule(null)}
          onPick={async (chosen: InstalledApp) => {
            await updateRule.mutateAsync(
              listCommands.updateRule(list.id, editingRule.id, {
                kind: "app",
                value: chosen.bundleId,
                label: chosen.name,
              }),
            );
            setEditingRule(null);
          }}
        />
      ) : null}

      {editingRule && editingRule.kind !== "app" ? (
        <RuleEditDialog
          key={editingRule.id}
          rule={editingRule}
          onClose={() => setEditingRule(null)}
          onSave={async (spec) => {
            await updateRule.mutateAsync(listCommands.updateRule(list.id, editingRule.id, spec));
            setEditingRule(null);
          }}
        />
      ) : null}

      {isPickingApp ? (
        <AppPickerDialog
          blockedIds={blockedAppIds}
          onClose={() => setIsPickingApp(false)}
          onPick={async (chosen: InstalledApp) => {
            await addRule.mutateAsync(
              listCommands.addRule(list.id, {
                kind: "app",
                value: chosen.bundleId,
                label: chosen.name,
              }),
            );
            setIsPickingApp(false);
          }}
        />
      ) : null}

      {isEditingOptions ? (
        <ListOptionsDialog
          key={list.id}
          list={list}
          defaults={defaultLimits(data.policy)}
          onClose={() => setIsEditingOptions(false)}
          onRequestDelete={() => {
            setIsEditingOptions(false);
            setIsDeleting(true);
          }}
          onSave={async (options) => {
            await updateList.mutateAsync(listCommands.saveOptions(list.id, options));
          }}
        />
      ) : null}

      <AlertDialog
        open={isDeleting}
        onOpenChange={setIsDeleting}
        title={`Delete “${list.name}”?`}
        description={`${describeRuleCount(list.rules.length)} in this list will stop being blocked. This cannot be undone.`}
        confirmLabel="Delete"
        confirmVariant="destructive"
        onConfirm={async () => {
          await deleteList.mutateAsync(listCommands.remove(list.id));
        }}
      />
    </ScrollArea>
  );
}
