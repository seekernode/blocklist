/**
 * The in-app agent's conversation and its loop.
 *
 * One conversation, held in memory. Each message runs the Vercel AI SDK's
 * `generateText` tool loop against whichever model `resolveAgentModel()`
 * picks; tools are the catalogue in `domain/agent/agent-tools.ts`, run by
 * `agent-tool-runner.ts`. The screen never polls: every change to the
 * transcript is broadcast as `agent:updated`.
 *
 * The model gets the app's current state in its instructions every turn, and
 * `read_state` for anything that changed since.
 */

import {
  generateText,
  jsonSchema,
  stepCountIs,
  tool,
  type ModelMessage,
  type StopCondition,
  type ToolSet,
} from "ai";

import { notify } from "../../../bridge/notify";
import { logger } from "../../log";
import { rust } from "../../rust";

import { resolveAgentModel } from "../../data/agent/agent-model";
import { CLAUDE_CODE_METADATA_KEY } from "../../data/agent/claude-code-model";
import { buildAgentInstructions } from "../../domain/agent/agent-prompt";
import { AGENT_TOOLS } from "../../domain/agent/agent-tools";
import {
  updateAssistant,
  upsertTool,
  type AssistantItem,
  type Conversation,
  type ToolActivity,
  type TranscriptItem,
} from "../../domain/agent/transcript";
import { runAgentTool } from "./agent-tool-runner";

/** Enough for "look something up, make a few changes, confirm". */
const MAX_STEPS = 10;
/** Older turns fall away; the state in the instructions keeps the model current. */
const MAX_HISTORY_MESSAGES = 40;

type ToolSchema = Parameters<typeof jsonSchema>[0];

/** Tools that return something the model asked to know, rather than change anything. */
const READ_TOOLS = new Set(AGENT_TOOLS.filter((spec) => !spec.toCommand).map((spec) => spec.name));

/**
 * Claude Code can write its reply alongside the changes it requests and mark
 * the step final, saving a whole CLI run. That reply was written before the
 * results, so it only stands when every request was a change and every change
 * succeeded; otherwise the loop carries on and the model answers from them.
 */
function answeredInOneStep(failed: Set<string>): StopCondition<ToolSet> {
  return ({ steps }) => {
    const last = steps[steps.length - 1];
    if (!last || last.providerMetadata?.[CLAUDE_CODE_METADATA_KEY]?.final !== true) return false;
    if (last.text.trim().length === 0 || last.toolCalls.length === 0) return false;
    if (last.toolResults.length !== last.toolCalls.length) return false;
    return last.toolCalls.every(
      (call) => !READ_TOOLS.has(call.toolName) && !failed.has(call.toolCallId),
    );
  };
}

let items: TranscriptItem[] = [];
let history: ModelMessage[] = [];
let running: AbortController | null = null;

export async function getConversation(): Promise<Conversation> {
  const resolved = await resolveAgentModel();
  return {
    items,
    running: running !== null,
    modelName: resolved.ok ? resolved.name : null,
    unavailable: resolved.ok ? null : resolved.reason,
  };
}

function publish(): void {
  void getConversation().then((conversation) => notify("agent:updated", conversation));
}

function changeAssistant(id: string, change: (item: AssistantItem) => AssistantItem): void {
  items = updateAssistant(items, id, change);
  publish();
}

/** Drops the oldest turns, never splitting a tool call from its result. */
function trimHistory(messages: ModelMessage[]): ModelMessage[] {
  if (messages.length <= MAX_HISTORY_MESSAGES) return messages;
  let start = messages.length - MAX_HISTORY_MESSAGES;
  while (start < messages.length && messages[start].role !== "user") start += 1;
  return messages.slice(start);
}

/** The AI SDK wraps retried failures; the last attempt holds the real reason. */
function describeError(error: unknown): string {
  const inner =
    typeof error === "object" && error !== null && "lastError" in error
      ? (error as { lastError: unknown }).lastError
      : error;
  const message = inner instanceof Error ? inner.message : String(inner);
  return message.length > 0 ? message : "Something went wrong.";
}

function buildTools(assistantId: string, failed: Set<string>): ToolSet {
  const report = (activity: ToolActivity) =>
    changeAssistant(assistantId, (item) => upsertTool(item, activity));

  return Object.fromEntries(
    AGENT_TOOLS.map((spec) => [
      spec.name,
      tool({
        description: spec.description,
        inputSchema: jsonSchema(spec.parameters as ToolSchema),
        execute: async (input: unknown, { toolCallId }) => {
          const base = { id: toolCallId, name: spec.name, title: spec.activity };
          report({ ...base, status: "running", summary: "" });
          const outcome = await runAgentTool(spec.name, input);
          if (outcome.status === "error") failed.add(toolCallId);
          report({ ...base, status: outcome.status, summary: outcome.summary });
          return outcome.output;
        },
      }),
    ]),
  );
}

async function runTurn(
  model: Extract<Awaited<ReturnType<typeof resolveAgentModel>>, { ok: true }>,
  assistantId: string,
  controller: AbortController,
): Promise<void> {
  try {
    const { prompt } = await rust<{ prompt: string }>("commands:state");
    const failed = new Set<string>();
    const result = await generateText({
      model: model.model,
      instructions: buildAgentInstructions(prompt, new Date()),
      messages: history,
      tools: buildTools(assistantId, failed),
      stopWhen: [stepCountIs(MAX_STEPS), answeredInOneStep(failed)],
      abortSignal: controller.signal,
      maxRetries: 1,
    });
    history = trimHistory([...history, ...result.responseMessages]);

    const text = result.text.trim();
    changeAssistant(assistantId, (item) => ({
      ...item,
      text: text.length > 0 ? text : item.tools.length > 0 ? "Done." : "",
      status: "done",
    }));
    logger.info("agent", `Turn finished with ${model.name} in ${result.steps.length} step(s).`);
  } catch (error) {
    const stopped = controller.signal.aborted;
    const reason = describeError(error);
    if (!stopped) logger.warn("agent", `Turn failed with ${model.name}: ${reason}`);
    changeAssistant(assistantId, (item) => ({
      ...item,
      tools: item.tools.map((activity) =>
        activity.status === "running"
          ? { ...activity, status: "error", summary: stopped ? "Stopped" : reason }
          : activity,
      ),
      status: stopped ? "stopped" : "error",
      error: stopped ? null : reason,
    }));
  } finally {
    if (running === controller) running = null;
    publish();
  }
}

/** Starts a turn and returns at once; progress arrives as `agent:updated`. */
export async function sendMessage(text: string): Promise<Conversation> {
  const trimmed = text.trim();
  if (trimmed.length === 0) throw new Error("Type a message first.");
  if (running) throw new Error("The assistant is still working on your last message.");

  const model = await resolveAgentModel();
  if (!model.ok) throw new Error(model.reason);

  const stamp = Date.now().toString(36);
  const assistantId = `assistant-${stamp}`;
  items = [
    ...items,
    { id: `user-${stamp}`, role: "user", text: trimmed },
    {
      id: assistantId,
      role: "assistant",
      text: "",
      tools: [],
      status: "thinking",
      error: null,
      model: model.name,
    },
  ];
  history = trimHistory([...history, { role: "user", content: trimmed }]);

  const controller = new AbortController();
  running = controller;
  void runTurn(model, assistantId, controller);
  return getConversation();
}

export function stopTurn(): void {
  running?.abort();
}

export async function resetConversation(): Promise<Conversation> {
  running?.abort();
  running = null;
  items = [];
  history = [];
  const conversation = await getConversation();
  notify("agent:updated", conversation);
  return conversation;
}
