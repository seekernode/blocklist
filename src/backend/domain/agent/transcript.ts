/**
 * What the assistant screen shows: the conversation as display state, kept
 * apart from the messages the model sees. Tool activity lives inside the
 * assistant message it happened in and is updated in place by call id, so a
 * row moves from running to done instead of a second row appearing.
 *
 * Pure: nothing here touches disk or the network.
 */

export type ToolStatus = "running" | "success" | "error";

export interface ToolActivity {
  id: string;
  name: string;
  /** "Adding rules" */
  title: string;
  status: ToolStatus;
  /** One line: what happened, or why it didn't. */
  summary: string;
}

export type AssistantStatus = "thinking" | "done" | "error" | "stopped";

export type TranscriptItem =
  | { id: string; role: "user"; text: string }
  | {
      id: string;
      role: "assistant";
      text: string;
      tools: ToolActivity[];
      status: AssistantStatus;
      error: string | null;
      /** Who answered, e.g. "Claude Haiku" — the model can change between messages. */
      model: string;
    };

export type AssistantItem = Extract<TranscriptItem, { role: "assistant" }>;

export interface Conversation {
  items: TranscriptItem[];
  running: boolean;
  /** Which model answers the next message, e.g. "Claude Haiku"; null when none can. */
  modelName: string | null;
  /** Why the assistant can't run right now, in a sentence; null when it can. */
  unavailable: string | null;
}

export function updateAssistant(
  items: TranscriptItem[],
  id: string,
  change: (item: AssistantItem) => AssistantItem,
): TranscriptItem[] {
  return items.map((item) => (item.id === id && item.role === "assistant" ? change(item) : item));
}

/** Adds the activity, or replaces the one with the same id. */
export function upsertTool(item: AssistantItem, activity: ToolActivity): AssistantItem {
  const exists = item.tools.some((tool) => tool.id === activity.id);
  return {
    ...item,
    tools: exists
      ? item.tools.map((tool) => (tool.id === activity.id ? activity : tool))
      : [...item.tools, activity],
  };
}
