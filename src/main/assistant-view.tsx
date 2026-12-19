import * as React from "react";

import { CalendarClock, Check, Copy, LockOpen, Pause, Scale } from "lucide-react";
import {
  AIChat,
  Button,
  EmptyState,
  Markdown,
  ScrollArea,
  Text,
  Toolbar,
  ToolbarActions,
  ToolbarContent,
  ToolbarRow,
  ToolbarTitle,
} from "@/ui/components";

import { ComposerModelMenu } from "../components/composer-model-menu";
import { openModelSettings } from "../lib/ai-providers";
import {
  useAgentAction,
  useConversation,
  type AssistantItem,
  type ToolActivity,
  type TranscriptItem,
} from "../lib/agent";

/**
 * The user messages whose reply came from a different model than the reply
 * before, so the chat can mark where the switch happened.
 */
function modelSwitches(items: TranscriptItem[]): Map<string, string> {
  const switches = new Map<string, string>();
  let previous: string | null = null;
  items.forEach((item, index) => {
    if (item.role !== "assistant") return;
    const asked = items[index - 1];
    if (previous !== null && item.model !== previous && asked?.role === "user") {
      switches.set(asked.id, item.model);
    }
    previous = item.model;
  });
  return switches;
}

/** Starter prompts for an empty chat. They fill the composer rather than send, so they can be adjusted first. */
const SUGGESTIONS = [
  { icon: CalendarClock, text: "Block Discord and Reddit on weekdays 9 to 6" },
  { icon: LockOpen, text: "What’s unlocked right now?" },
  { icon: Scale, text: "Let the Weekend list negotiate instead" },
  { icon: Pause, text: "Pause everything for 15 minutes" },
];

function ToolRow({ activity }: { activity: ToolActivity }) {
  return (
    <AIChat.Tool.Root status={activity.status}>
      <AIChat.Tool.Trigger>
        <AIChat.Tool.Name>{activity.title}</AIChat.Tool.Name>
        {activity.summary.length > 0 ? (
          <AIChat.Tool.Summary>{activity.summary}</AIChat.Tool.Summary>
        ) : null}
      </AIChat.Tool.Trigger>
    </AIChat.Tool.Root>
  );
}

/** The window is unselectable by default; the conversation is text people want to copy. */
const SELECTABLE = "select-text cursor-text";

function CopyReply({ text }: { text: string }) {
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <AIChat.Message.Actions>
      <AIChat.Message.Action tooltip={copied ? "Copied" : "Copy"} asChild>
        <Button
          iconOnly
          variant="transparent"
          size="small"
          aria-label="Copy reply"
          onClick={() => {
            void window.blocklist.ipc
              .invoke("agent:copy", { text })
              .then(() => setCopied(true));
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </AIChat.Message.Action>
    </AIChat.Message.Actions>
  );
}

function AssistantMessage({ item }: { item: AssistantItem }) {
  const working = item.status === "thinking";
  const toolRunning = item.tools.some((activity) => activity.status === "running");

  return (
    <>
      <AIChat.Message.Root from="assistant">
        <AIChat.Message.Content className={SELECTABLE}>
          {item.tools.map((activity) => (
            <ToolRow key={activity.id} activity={activity} />
          ))}
          {item.text.length > 0 ? <Markdown>{item.text}</Markdown> : null}
          {working && !toolRunning ? (
            <AIChat.Reasoning.Root status="streaming">
              <AIChat.Reasoning.Trigger>Thinking…</AIChat.Reasoning.Trigger>
            </AIChat.Reasoning.Root>
          ) : null}
        </AIChat.Message.Content>
        {!working && item.text.trim().length > 0 ? <CopyReply text={item.text} /> : null}
      </AIChat.Message.Root>

      {item.status === "error" && item.error ? (
        <AIChat.Message.Root from="system">
          <AIChat.Message.Content className={SELECTABLE}>{item.error}</AIChat.Message.Content>
        </AIChat.Message.Root>
      ) : null}
      {item.status === "stopped" ? (
        <AIChat.Message.Root from="system">
          <AIChat.Message.Content>Stopped.</AIChat.Message.Content>
        </AIChat.Message.Root>
      ) : null}
    </>
  );
}

export function AssistantView() {
  const { data } = useConversation();
  const send = useAgentAction<{ text: string }>("agent:send");
  const stop = useAgentAction("agent:stop");
  const reset = useAgentAction("agent:reset");
  const [prompt, setPrompt] = React.useState("");
  const inputRef = React.useRef<HTMLTextAreaElement>(null);

  const suggest = (text: string) => {
    setPrompt(text);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(text.length, text.length);
    });
  };

  const items = data?.items ?? [];
  const switches = modelSwitches(items);
  const running = data?.running ?? false;
  const unavailable = data?.unavailable ?? null;
  const canSend = !running && unavailable === null && prompt.trim().length > 0;

  const submit = () => {
    if (!canSend) return;
    const text = prompt;
    setPrompt("");
    send.mutate({ text }, { onError: () => setPrompt(text) });
  };

  const header = (
    <Toolbar>
      <ToolbarContent>
        <ToolbarTitle>Assistant</ToolbarTitle>
      </ToolbarContent>
      <ToolbarActions>
        <Button onClick={() => reset.mutate()} disabled={items.length === 0 || reset.isPending}>
          New Chat
        </Button>
      </ToolbarActions>
    </Toolbar>
  );

  const composer = (
    <Toolbar position="bottom" disableLayoutTransition className="min-h-0 px-2 pb-2 no-drag">
      <ToolbarRow className="h-auto">
        <AIChat.Composer.Root
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <AIChat.Composer.Surface>
            <AIChat.Composer.Row>
              <AIChat.Composer.Input
                ref={inputRef}
                value={prompt}
                onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) =>
                  setPrompt(event.target.value)
                }
                placeholder={
                  unavailable === null
                    ? "Ask to block something, unlock it, or change a list…"
                    : "Choose a model to start"
                }
                disabled={unavailable !== null}
              />
            </AIChat.Composer.Row>
            <AIChat.Composer.Row>
              <AIChat.Composer.Actions className="items-center">
                {/* Locked mid-reply: the running turn already has its model. */}
                <ComposerModelMenu use="assistant" disabled={running} />
              </AIChat.Composer.Actions>
              <AIChat.Composer.Actions>
                <AIChat.Composer.Submit
                  action={running ? "stop" : "send"}
                  onClick={running ? () => stop.mutate() : undefined}
                  disabled={!running && !canSend}
                />
              </AIChat.Composer.Actions>
            </AIChat.Composer.Row>
          </AIChat.Composer.Surface>
        </AIChat.Composer.Root>
      </ToolbarRow>
    </Toolbar>
  );

  return (
    <ScrollArea
      className="h-full"
      autoScrollToBottom
      showScrollToBottomButton
      toolbar={header}
      footer={composer}
    >
      <AIChat.Conversation.Content>
        {items.length === 0 ? (
          unavailable !== null ? (
            <EmptyState
              placement="viewport"
              title="Choose a model for the assistant"
              description={unavailable}
              actions={<Button onClick={openModelSettings}>Open AI Settings</Button>}
            />
          ) : (
            <EmptyState
              placement="viewport"
              title="Manage your blocks by asking"
              description="Block sites and apps, set schedules, or check what’s unlocked — in plain words."
              actions={SUGGESTIONS.map(({ icon: Icon, text }) => (
                <Button
                  key={text}
                  variant="muted"
                  className="justify-start"
                  onClick={() => suggest(text)}
                >
                  <Icon aria-hidden className="size-4 shrink-0 text-secondary" />
                  {text}
                </Button>
              ))}
            />
          )
        ) : null}

        {items.map((item) =>
          item.role === "user" ? (
            <React.Fragment key={item.id}>
              {switches.has(item.id) ? (
                <Text as="p" variant="small" color="tertiary" align="center" className="py-1">
                  Switched to {switches.get(item.id)}
                </Text>
              ) : null}
              <AIChat.Message.Root from="user">
                <AIChat.Message.Content className={SELECTABLE}>{item.text}</AIChat.Message.Content>
              </AIChat.Message.Root>
            </React.Fragment>
          ) : (
            <AssistantMessage key={item.id} item={item} />
          ),
        )}
        <AIChat.Conversation.Anchor />
      </AIChat.Conversation.Content>
    </ScrollArea>
  );
}
