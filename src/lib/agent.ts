/**
 * The assistant's conversation lives in the backend; this reads it and keeps it
 * live. Every change — a tool starting, finishing, the reply arriving — comes
 * in as an `agent:updated` broadcast, so the screen never polls.
 */

import * as React from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/ui/components";

import type {
  AssistantItem,
  Conversation,
  ToolActivity,
  TranscriptItem,
} from "@main/domain/agent/transcript";

import { errorMessage } from "./blocklist";

export type { AssistantItem, Conversation, ToolActivity, TranscriptItem };

export const AGENT_QUERY_KEY = ["agent"] as const;

function ipc() {
  return window.blocklist.ipc;
}

function isConversation(value: unknown): value is Conversation {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items)
  );
}

export function useConversation() {
  const queryClient = useQueryClient();

  React.useEffect(() => {
    const apply = (value: unknown) => {
      if (isConversation(value)) queryClient.setQueryData(AGENT_QUERY_KEY, value);
    };
    // Switching the model in Settings changes who answers, so re-read.
    const refresh = () => void queryClient.invalidateQueries({ queryKey: AGENT_QUERY_KEY });

    const offs = [
      ipc().on("agent:updated", (_event, conversation) => apply(conversation)),
      ipc().onNotification("agent:updated", (params) => {
        apply(Array.isArray(params) ? params[0] : params);
      }),
      ipc().on("ai:updated", refresh),
      ipc().onNotification("ai:updated", refresh),
    ];
    return () => offs.forEach((off) => off());
  }, [queryClient]);

  return useQuery({
    queryKey: AGENT_QUERY_KEY,
    queryFn: () => ipc().invoke<Conversation>("agent:getConversation"),
    staleTime: Infinity,
  });
}

export function useAgentAction<TArgs = void>(channel: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: TArgs) => ipc().invoke<Conversation | undefined>(channel, args),
    onSuccess: (conversation) => {
      if (isConversation(conversation)) queryClient.setQueryData(AGENT_QUERY_KEY, conversation);
    },
    onError: (error: unknown) => {
      toast.error(errorMessage(error));
    },
  });
}
