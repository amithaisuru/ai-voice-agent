"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { toast } from "sonner";
import { conversationReducer, initialConversation, toHistory } from "@/lib/realtime/conversation";
import type { GeminiFunctionCall, GeminiFunctionResponse, LiveSessionKey, Turn } from "@/lib/realtime/events";
import { FatalSessionError, SessionManager, type SessionStatus } from "@/lib/realtime/session-manager";
import { runToolCall, type ToolResult } from "@/lib/realtime/tools";
import { createClient } from "@/lib/supabase/client";
import type { Task } from "@/lib/tasks";

type Streams = { mic: MediaStream | null; remote: MediaStream | null };

export function useVoiceAgent() {
  const [conversation, dispatch] = useReducer(conversationReducer, initialConversation);
  const [status, setStatus] = useState<SessionStatus>("idle");
  const [muted, setMuted] = useState(false);
  const [streams, setStreams] = useState<Streams>({ mic: null, remote: null });
  // Tasks added in this conversation, kept current as the agent edits them.
  const [sessionTasks, setSessionTasks] = useState<Task[]>([]);
  const [toolsRunning, setToolsRunning] = useState(0);

  // The session manager reads the latest conversation outside React renders.
  const conversationRef = useRef(conversation);
  useEffect(() => {
    conversationRef.current = conversation;
  }, [conversation]);

  const managerRef = useRef<SessionManager | null>(null);
  // Read by the session manager, outside React renders.
  const toolsRunningRef = useRef(0);
  useEffect(() => {
    const supabase = createClient();

    function applyResult(name: string, result: ToolResult) {
      const changed = result.tasks ?? [];
      const deleted = new Set(result.deleted_ids ?? []);
      if (changed.length === 0 && deleted.size === 0) return;
      setSessionTasks((prev) => {
        const byId = new Map(changed.map((t) => [t.id, t]));
        const next = prev.filter((t) => !deleted.has(t.id)).map((t) => byId.get(t.id) ?? t);
        if (name === "add_tasks") next.push(...changed.filter((t) => !prev.some((p) => p.id === t.id)));
        return next;
      });
    }

    // Ids the server cancelled because she interrupted; those calls must not run.
    const cancelled = new Set<string>();

    // Runs the model's tool calls in order, then returns all results at once.
    // The tools are blocking, so the model waits for them and then speaks.
    async function runTools(calls: GeminiFunctionCall[]) {
      toolsRunningRef.current++;
      setToolsRunning((n) => n + 1);
      try {
        const responses: GeminiFunctionResponse[] = [];
        for (const call of calls) {
          if (cancelled.has(call.id)) continue;
          const result = await runToolCall(supabase, call);
          applyResult(call.name, result);
          if (!cancelled.has(call.id)) responses.push({ id: call.id, name: call.name, response: result.output });
        }
        // If the connection dropped meanwhile, the resumed session or the
        // reconnect prompt picks up from the updated task list.
        if (responses.length > 0) managerRef.current?.sendToolResponse(responses);
      } finally {
        toolsRunningRef.current--;
        setToolsRunning((n) => n - 1);
      }
    }

    const manager = new SessionManager({
      fetchSessionKey: (history, resumeHandle) => fetchSessionKey(supabase, history, resumeHandle),
      getHistory: () => toHistory(conversationRef.current.items),
      isIdle: () => conversationRef.current.activity === "listening" && toolsRunningRef.current === 0,
      onEvent: (event) => {
        dispatch({ type: "voice_event", event });
        if (event.type === "tool_call") void runTools(event.calls);
        if (event.type === "tool_call_cancelled") event.ids.forEach((id) => cancelled.add(id));
      },
      onStatus: (next) => {
        if (next === "connecting" || next === "reconnecting") dispatch({ type: "session_reset" });
        setStatus(next);
      },
      onStreams: setStreams,
      onError: (message) => toast.error(message),
    });
    managerRef.current = manager;
    return () => {
      manager.stop();
      managerRef.current = null;
    };
  }, []);

  const start = useCallback(() => void managerRef.current?.start(), []);
  const stop = useCallback(() => managerRef.current?.stop(), []);
  const toggleMute = useCallback(() => {
    const next = !muted;
    managerRef.current?.setMuted(next);
    setMuted(next);
  }, [muted]);

  return {
    status,
    activity: conversation.activity,
    items: conversation.items,
    muted,
    sessionTasks,
    updatingTasks: toolsRunning > 0,
    micStream: streams.mic,
    remoteStream: streams.remote,
    start,
    stop,
    toggleMute,
  };
}

async function fetchSessionKey(
  supabase: ReturnType<typeof createClient>,
  history: Turn[],
  resumeHandle: string | null,
): Promise<LiveSessionKey> {
  const { data, error } = await supabase.functions.invoke<LiveSessionKey>("realtime-session", {
    body: {
      history,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(resumeHandle ? { resume_handle: resumeHandle } : {}),
    },
  });
  if (error) {
    const status = error instanceof FunctionsHttpError ? (error.context as Response).status : 0;
    if (status === 401 || status === 403) {
      throw new FatalSessionError("Your login has expired. Sign in again to continue.");
    }
    throw error;
  }
  if (!data?.client_secret || !data.websocket_url) {
    throw new Error("The server did not return a voice session key. Is realtime-session up to date?");
  }
  return data;
}
