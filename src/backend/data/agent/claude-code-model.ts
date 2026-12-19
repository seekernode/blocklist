/**
 * The user's Claude Code, as a Vercel AI SDK language model.
 *
 * The `claude` CLI has no way to hand a tool call back to the app that
 * started it, so each model call renders the conversation and the tool
 * catalogue into one prompt and asks for a single structured step through
 * `--json-schema`: what to say, and which tools to call. The AI SDK treats the
 * result like any provider's tool calls — it runs the tools, appends the
 * results, and calls again — so the agent loop is the SDK's, the same one the
 * OpenAI-compatible endpoints get.
 *
 * Every call is a fresh CLI process with no tools, settings or saved session
 * of its own (see `claude:run` in the Rust IPC layer).
 */

import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4FunctionTool,
  LanguageModelV4GenerateResult,
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";

import { askClaude } from "../negotiation/claude-code-gateway";

/** Several tool rounds can happen per message, and each starts the CLI afresh. */
const STEP_TIMEOUT_MS = 120_000;

const EMPTY_USAGE: LanguageModelV4Usage = {
  inputTokens: {
    total: undefined,
    noCache: undefined,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

interface Step {
  text: string;
  toolCalls: Array<{ tool: string; input: unknown }>;
  /** `text` is the finished reply, written before the results came back. */
  final: boolean;
}

/**
 * Where the step's `final` flag travels. The agent loop decides whether to
 * honour it, since only it knows which requests succeeded.
 */
export const CLAUDE_CODE_METADATA_KEY = "claudeCode";

// The reply names them `requests` / `action` so the model doesn't mistake them
// for tools it can call itself; inside, they are ordinary tool calls.

function functionTools(options: LanguageModelV4CallOptions): LanguageModelV4FunctionTool[] {
  return (options.tools ?? []).filter(
    (tool): tool is LanguageModelV4FunctionTool => tool.type === "function",
  );
}

function stepSchema(toolNames: string[]): object {
  const properties: Record<string, unknown> = {
    text: {
      type: "string",
      description: "What to tell the user. Leave it empty while you still need tool results.",
    },
  };
  if (toolNames.length > 0) {
    properties.requests = {
      type: "array",
      description: "Actions for Block List to run now. Empty when you are done.",
      items: {
        type: "object",
        properties: {
          action: { type: "string", enum: toolNames },
          input: { type: "object", description: "Arguments matching the action's parameters." },
        },
        required: ["action", "input"],
      },
    };
    properties.final = {
      type: "boolean",
      description:
        "True when `text` is already your full reply and you need nothing back from the requests.",
    };
  }
  return {
    type: "object",
    additionalProperties: false,
    properties,
    required: Object.keys(properties),
  };
}

function renderSystem(prompt: LanguageModelV4Prompt, tools: LanguageModelV4FunctionTool[]): string {
  const system = prompt
    .flatMap((message) => (message.role === "system" ? [message.content] : []))
    .join("\n\n");
  if (tools.length === 0) return system;

  const catalogue = tools
    .map(
      (tool) =>
        `## ${tool.name}\n${tool.description ?? ""}\nParameters (JSON Schema): ${JSON.stringify(tool.inputSchema)}`,
    )
    .join("\n\n");

  // Claude Code knows tools of its own, which are all switched off here. It
  // once tried to call `find_apps` as one of those, got "not available", and
  // gave up — so the catalogue is framed as requests it writes, never calls.
  return `${system}

# Actions Block List can run for you
These are NOT tools you can call yourself, and you have no tools of your own. You ask Block List to run them by listing them in \`requests\` in your JSON reply. Block List runs them and sends you the results in the next message, inside <tool_result> tags. "Tools" above means these actions.

${catalogue}

# Taking a step
Each reply is one JSON step:
- \`requests\`: the actions to run now, each with \`action\` (its name) and \`input\` (its parameters).
- \`text\`: what to tell the user. Leave it empty while you are waiting for results.
- \`final\`: whether \`text\` is already your whole reply.
When you need results before you can answer, list the requests, leave \`text\` empty and set \`final\` to false. When you are finished, put your reply in \`text\`, leave \`requests\` empty and set \`final\` to true.

Each step starts you afresh, so save one when you can: if you are only making changes and already know what to say, list the requests, write the reply in \`text\` as though they worked, and set \`final\` to true. If any of them fails, Block List sends you the results and you answer again. Never do this when you need something back — looking up apps, reading state, or anything you have to check first. Never say an action is unavailable — request it.`;
}

function renderOutput(output: unknown): string {
  if (typeof output !== "object" || output === null) return String(output);
  const record = output as { type?: string; value?: unknown; reason?: string };
  switch (record.type) {
    case "text":
    case "error-text":
      return String(record.value);
    case "json":
    case "error-json":
      return JSON.stringify(record.value);
    case "execution-denied":
      return `Not run${record.reason ? `: ${record.reason}` : "."}`;
    default:
      return JSON.stringify(record.value ?? output);
  }
}

/** The conversation so far, in a form any model reads without special training. */
function renderConversation(prompt: LanguageModelV4Prompt): string {
  const lines: string[] = [];
  for (const message of prompt) {
    if (message.role === "system") continue;
    for (const part of message.content) {
      if (part.type === "text") {
        lines.push(`<${message.role}>\n${part.text}\n</${message.role}>`);
      } else if (part.type === "tool-call") {
        lines.push(`<request action="${part.toolName}">${JSON.stringify(part.input)}</request>`);
      } else if (part.type === "tool-result") {
        lines.push(
          `<tool_result name="${part.toolName}">${renderOutput(part.output)}</tool_result>`,
        );
      }
    }
  }
  return lines.join("\n\n");
}

function readStep(raw: string): Step {
  const parsed: unknown = JSON.parse(raw);
  const record =
    typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const calls = Array.isArray(record.requests) ? record.requests : [];
  return {
    text: typeof record.text === "string" ? record.text : "",
    final: record.final === true,
    toolCalls: calls.flatMap((call) => {
      if (typeof call !== "object" || call === null) return [];
      const { action, input } = call as { action?: unknown; input?: unknown };
      return typeof action === "string" ? [{ tool: action, input: input ?? {} }] : [];
    }),
  };
}

export function claudeCodeModel(modelId: string): LanguageModelV4 {
  async function generate(
    options: LanguageModelV4CallOptions,
  ): Promise<LanguageModelV4GenerateResult> {
    const tools = functionTools(options);
    const raw = await askClaude(
      modelId,
      renderSystem(options.prompt, tools),
      renderConversation(options.prompt),
      stepSchema(tools.map((tool) => tool.name)),
      STEP_TIMEOUT_MS,
      options.abortSignal,
    );
    const step = readStep(raw);

    const content: LanguageModelV4GenerateResult["content"] = [];
    if (step.text.trim().length > 0) content.push({ type: "text", text: step.text });
    for (const call of step.toolCalls) {
      content.push({
        type: "tool-call",
        toolCallId: crypto.randomUUID(),
        toolName: call.tool,
        input: JSON.stringify(call.input),
      });
    }

    const answered = step.final && step.text.trim().length > 0 && step.toolCalls.length > 0;

    return {
      content,
      finishReason: {
        unified: step.toolCalls.length > 0 ? "tool-calls" : "stop",
        raw: undefined,
      },
      usage: EMPTY_USAGE,
      warnings: [],
      ...(answered ? { providerMetadata: { [CLAUDE_CODE_METADATA_KEY]: { final: true } } } : {}),
    };
  }

  return {
    specificationVersion: "v4",
    provider: "claude-code",
    modelId,
    supportedUrls: {},
    doGenerate: generate,

    // The CLI answers in one piece, so a stream is just that answer replayed.
    async doStream(options) {
      const result = await generate(options);
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          for (const part of result.content) {
            if (part.type === "text") {
              const id = crypto.randomUUID();
              controller.enqueue({ type: "text-start", id });
              controller.enqueue({ type: "text-delta", id, delta: part.text });
              controller.enqueue({ type: "text-end", id });
            } else if (part.type === "tool-call") {
              controller.enqueue(part);
            }
          }
          controller.enqueue({
            type: "finish",
            usage: result.usage,
            finishReason: result.finishReason,
            providerMetadata: result.providerMetadata,
          });
          controller.close();
        },
      });
      return { stream };
    },
  };
}
