import type { Turn, VoiceEvent } from "./events";

// What the agent is doing right now, derived from live events.
export type Activity = "listening" | "user_speaking" | "thinking" | "assistant_speaking";

export type TranscriptItem = {
  id: string;
  role: "user" | "assistant";
  text: string;
  final: boolean;
  interrupted: boolean;
};

export type ConversationState = {
  activity: Activity;
  items: TranscriptItem[];
  // Gemini streams transcripts in pieces without item ids; these are the
  // turns still being written.
  openUser: string | null;
  openAssistant: string | null;
  nextId: number;
};

export type ConversationAction =
  | { type: "voice_event"; event: VoiceEvent }
  // A new connection is being opened; keep the transcript, reset live activity.
  | { type: "session_reset" };

export const initialConversation: ConversationState = {
  activity: "listening",
  items: [],
  openUser: null,
  openAssistant: null,
  nextId: 1,
};

export function conversationReducer(
  state: ConversationState,
  action: ConversationAction,
): ConversationState {
  if (action.type === "session_reset") {
    return closeTurns({ ...state, activity: "listening" });
  }

  const event = action.event;
  switch (event.type) {
    case "user_transcript": {
      let next = state;
      if (!next.openUser) {
        // Her transcript can lag behind the start of the reply: the tail of
        // what she said belongs to her turn just before the reply.
        const replyIndex = next.openAssistant ? next.items.findIndex((i) => i.id === next.openAssistant) : -1;
        const before = replyIndex > 0 ? next.items[replyIndex - 1] : undefined;
        if (before?.role === "user") {
          const items = next.items.map((i) => (i.id === before.id ? { ...i, text: joinText(i.text, event.text) } : i));
          return { ...next, items };
        }
        const id = `user-${next.nextId}`;
        const item: TranscriptItem = { id, role: "user", text: "", final: false, interrupted: false };
        const items =
          replyIndex === -1
            ? [...next.items, item]
            : [...next.items.slice(0, replyIndex), item, ...next.items.slice(replyIndex)];
        next = { ...next, items, openUser: id, nextId: next.nextId + 1 };
      }
      const activity = next.activity === "assistant_speaking" ? next.activity : "user_speaking";
      return { ...next, activity, items: append(next.items, next.openUser!, event.text) };
    }

    case "assistant_transcript": {
      let next = state;
      if (!next.openAssistant) {
        const id = `assistant-${next.nextId}`;
        next = {
          ...next,
          // The reply has started, so her turn is over.
          items: finalize([...next.items, { id, role: "assistant", text: "", final: false, interrupted: false }], next.openUser),
          openUser: null,
          openAssistant: id,
          nextId: next.nextId + 1,
        };
      }
      return { ...next, items: append(next.items, next.openAssistant!, event.text) };
    }

    case "user_activity":
      return event.speaking
        ? { ...state, activity: "user_speaking" }
        : state.activity === "user_speaking"
          ? { ...state, activity: "thinking" }
          : state;

    case "assistant_audio":
      if (event.playing) return { ...state, activity: "assistant_speaking" };
      return state.activity === "assistant_speaking" ? { ...state, activity: "listening" } : state;

    case "interrupted": {
      // Barge-in: mark the reply she cut off.
      const id =
        state.openAssistant ?? (state.activity === "assistant_speaking" ? lastAssistantId(state.items) : null);
      const items = id
        ? state.items.map((i) => (i.id === id ? { ...i, final: true, interrupted: true } : i))
        : state.items;
      return { ...state, items, openAssistant: null, activity: "user_speaking" };
    }

    case "turn_complete": {
      const next = closeTurns(state);
      // Audio may still be playing; assistant_audio moves to listening when it ends.
      const activity = next.activity === "assistant_speaking" ? next.activity : "listening";
      return { ...next, activity };
    }

    case "tool_call":
      return state.activity === "assistant_speaking" ? state : { ...state, activity: "thinking" };

    default:
      return state;
  }
}

/** Finished, non-empty turns in order; used to rebuild context on reconnect. */
export function toHistory(items: TranscriptItem[]): Turn[] {
  return items
    .filter((i) => i.text.trim().length > 0)
    .map((i) => ({ role: i.role, text: i.text.trim() }));
}

function append(items: TranscriptItem[], id: string, text: string) {
  return items.map((i) => (i.id === id ? { ...i, text: i.text + text } : i));
}

// Joins onto a finalized (trimmed) turn, keeping a space between words.
function joinText(text: string, more: string) {
  return /^\s/.test(more) || text.length === 0 ? (text + more).trim() : `${text} ${more}`.trim();
}

function finalize(items: TranscriptItem[], id: string | null) {
  if (!id) return items;
  return items.map((i) => (i.id === id ? { ...i, text: i.text.trim(), final: true } : i));
}

function closeTurns(state: ConversationState): ConversationState {
  return {
    ...state,
    items: finalize(finalize(state.items, state.openUser), state.openAssistant),
    openUser: null,
    openAssistant: null,
  };
}

function lastAssistantId(items: TranscriptItem[]) {
  return items.findLast((i) => i.role === "assistant")?.id ?? null;
}
