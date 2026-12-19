import * as React from "react";
import { ArrowUp, Check, Loader2, Square, X } from "lucide-react";

import { cn } from "../utils";
import { SimpleTooltip } from "./primitives";

// ---------------------------------------------------------------------------
// Markdown: the subset assistant replies use, rendered without HTML injection.

function inline(text: string, keyPrefix: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|_[^_\s][^_]*_|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let n = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${n++}`;
    if (token.startsWith("`")) {
      out.push(
        <code key={key} className="rounded bg-control px-1 font-mono text-[12px]">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      out.push(<strong key={key}>{inline(token.slice(2, -2), key)}</strong>);
    } else if (token.startsWith("[")) {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token) ?? [];
      out.push(
        <a key={key} href={href} target="_blank" rel="noreferrer" className="text-accent underline">
          {label}
        </a>,
      );
    } else {
      out.push(<em key={key}>{inline(token.slice(1, -1), key)}</em>);
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ children, className }: { children: string; className?: string }) {
  const blocks: React.ReactNode[] = [];
  const lines = children.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) body.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={key++} className="overflow-x-auto rounded-lg bg-control p-3 font-mono text-[12px]">
          {body.join("\n")}
        </pre>,
      );
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push(
        <p key={key++} className="font-semibold">
          {inline(heading[2], `h${key}`)}
        </p>,
      );
      i++;
      continue;
    }
    if (/^\s*([-*•]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const entries: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+\.)\s+/.test(lines[i])) {
        entries.push(lines[i].replace(/^\s*([-*•]|\d+\.)\s+/, ""));
        i++;
      }
      const Tag = ordered ? "ol" : "ul";
      blocks.push(
        <Tag key={key++} className={cn("flex flex-col gap-1 pl-5", ordered ? "list-decimal" : "list-disc")}>
          {entries.map((entry, index) => (
            <li key={index}>{inline(entry, `l${key}-${index}`)}</li>
          ))}
        </Tag>,
      );
      continue;
    }
    if (line.trim() === "") {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !/^(#{1,4}\s|```|\s*([-*•]|\d+\.)\s)/.test(lines[i])) {
      para.push(lines[i++]);
    }
    blocks.push(
      <p key={key++} className="whitespace-pre-wrap">
        {inline(para.join("\n"), `p${key}`)}
      </p>,
    );
  }
  return <div className={cn("flex flex-col gap-2 leading-[19px]", className)}>{blocks}</div>;
}

// ---------------------------------------------------------------------------
// Conversation and messages

function ConversationContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("mx-auto flex w-full max-w-3xl flex-col gap-4 px-5 pt-2 pb-6", className)} {...props} />;
}

function ConversationAnchor() {
  return <div aria-hidden className="h-px" />;
}

type From = "user" | "assistant" | "system";
const MessageFrom = React.createContext<From>("assistant");

function MessageRoot({ from, className, ...props }: React.HTMLAttributes<HTMLDivElement> & { from: From }) {
  return (
    <MessageFrom.Provider value={from}>
      <div
        data-from={from}
        className={cn(
          "group/message flex flex-col gap-1",
          from === "user" ? "items-end" : from === "system" ? "items-center" : "items-start",
          className,
        )}
        {...props}
      />
    </MessageFrom.Provider>
  );
}

function MessageContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  const from = React.useContext(MessageFrom);
  return (
    <div
      className={cn(
        from === "user" && "max-w-[80%] rounded-2xl bg-accent px-3.5 py-2 whitespace-pre-wrap text-white",
        from === "assistant" && "flex w-full flex-col gap-2 text-primary",
        from === "system" && "text-small text-tertiary",
        className,
      )}
      {...props}
    />
  );
}

function MessageActions({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex items-center gap-0.5 opacity-0 transition-opacity group-hover/message:opacity-100", className)} {...props} />;
}

function MessageAction({ tooltip, children }: { tooltip?: React.ReactNode; asChild?: boolean; children: React.ReactNode }) {
  return tooltip ? <SimpleTooltip content={tooltip}>{children}</SimpleTooltip> : <>{children}</>;
}

// ---------------------------------------------------------------------------
// Reasoning and tools

function ReasoningRoot({ status, className, ...props }: React.HTMLAttributes<HTMLDivElement> & { status?: "streaming" | "done" }) {
  return <div data-status={status} className={cn("flex items-center gap-2 text-secondary", className)} {...props} />;
}

function ReasoningTrigger({ children }: { children?: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 text-regular">
      <Loader2 className="size-3.5 animate-spin" />
      <span className="animate-pulse">{children}</span>
    </span>
  );
}

type ToolStatus = "running" | "done" | "error" | string;
const ToolStatusContext = React.createContext<ToolStatus>("done");

function ToolRoot({ status, className, ...props }: React.HTMLAttributes<HTMLDivElement> & { status: ToolStatus }) {
  return (
    <ToolStatusContext.Provider value={status}>
      <div data-status={status} className={cn("flex w-full items-center rounded-lg bg-well px-2.5 py-1.5", className)} {...props} />
    </ToolStatusContext.Provider>
  );
}

function ToolTrigger({ children }: { children?: React.ReactNode }) {
  const status = React.useContext(ToolStatusContext);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      {status === "running" ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin text-secondary" />
      ) : status === "error" || status === "failed" || status === "rejected" ? (
        <X className="size-3.5 shrink-0 text-support-red" />
      ) : (
        <Check className="size-3.5 shrink-0 text-support-green" />
      )}
      {children}
    </div>
  );
}

function ToolName({ children }: { children?: React.ReactNode }) {
  return <span className="shrink-0 font-medium text-primary">{children}</span>;
}

function ToolSummary({ children }: { children?: React.ReactNode }) {
  return <span className="min-w-0 truncate text-secondary">{children}</span>;
}

// ---------------------------------------------------------------------------
// Composer

function ComposerRoot({ className, ...props }: React.FormHTMLAttributes<HTMLFormElement>) {
  return <form className={cn("no-drag w-full", className)} {...props} />;
}

function ComposerSurface({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex w-full flex-col gap-1 rounded-2xl bg-white p-2 shadow-[0_0_0_0.5px_rgb(0_0_0/0.15),0_2px_8px_rgb(0_0_0/0.06)] dark:bg-white/8 dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.12)]",
        className,
      )}
      {...props}
    />
  );
}

function ComposerRow({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex w-full items-end justify-between gap-2", className)} {...props} />;
}

const ComposerInput = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function ComposerInput({ className, onKeyDown, ...props }, ref) {
    const innerRef = React.useRef<HTMLTextAreaElement | null>(null);
    React.useLayoutEffect(() => {
      const el = innerRef.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    }, [props.value]);
    return (
      <textarea
        ref={(node) => {
          innerRef.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
        rows={1}
        className={cn("max-h-40 min-h-[34px] w-full resize-none bg-transparent px-1.5 py-1.5 text-regular text-primary outline-none placeholder:text-tertiary disabled:opacity-60", className)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented) return;
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
        {...props}
      />
    );
  },
);

function ComposerActions({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex items-center gap-1", className)} {...props} />;
}

function ComposerSubmit({
  action = "send",
  onClick,
  disabled,
}: {
  action?: "send" | "stop";
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type={action === "send" && !onClick ? "submit" : "button"}
      aria-label={action === "send" ? "Send" : "Stop"}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 items-center justify-center rounded-full bg-accent text-white disabled:bg-foreground-10 disabled:text-tertiary"
    >
      {action === "send" ? <ArrowUp className="size-4" strokeWidth={2.5} /> : <Square className="size-3 fill-current" />}
    </button>
  );
}

export const AIChat = {
  Conversation: { Content: ConversationContent, Anchor: ConversationAnchor },
  Message: { Root: MessageRoot, Content: MessageContent, Actions: MessageActions, Action: MessageAction },
  Reasoning: { Root: ReasoningRoot, Trigger: ReasoningTrigger },
  Tool: { Root: ToolRoot, Trigger: ToolTrigger, Name: ToolName, Summary: ToolSummary },
  Composer: {
    Root: ComposerRoot,
    Surface: ComposerSurface,
    Row: ComposerRow,
    Input: ComposerInput,
    Actions: ComposerActions,
    Submit: ComposerSubmit,
  },
};
