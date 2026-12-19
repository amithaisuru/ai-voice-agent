// Gemini Live wire messages (the subset this app uses), and the simpler
// events the live client turns them into for the rest of the app.

export type GeminiFunctionCall = { id: string; name: string; args?: Record<string, unknown> };

/** One message from the server. Exactly one of the main fields is set. */
export type GeminiServerMessage = {
  setupComplete?: Record<string, never>;
  serverContent?: {
    modelTurn?: { parts?: { inlineData?: { mimeType?: string; data?: string }; text?: string }[] };
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    interrupted?: boolean;
    generationComplete?: boolean;
    turnComplete?: boolean;
  };
  toolCall?: { functionCalls?: GeminiFunctionCall[] };
  toolCallCancellation?: { ids?: string[] };
  goAway?: { timeLeft?: string };
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
  voiceActivity?: { type?: "ACTIVITY_START" | "ACTIVITY_END" };
  error?: { code?: number; message?: string; status?: string };
};

export type GeminiFunctionResponse = { id: string; name: string; response: Record<string, unknown> };

/** What the conversation UI and tool runner react to. */
export type VoiceEvent =
  | { type: "user_transcript"; text: string }
  | { type: "assistant_transcript"; text: string }
  | { type: "user_activity"; speaking: boolean }
  | { type: "assistant_audio"; playing: boolean }
  | { type: "interrupted" }
  | { type: "turn_complete" }
  | { type: "tool_call"; calls: GeminiFunctionCall[] }
  | { type: "tool_call_cancelled"; ids: string[] };

/** A finished turn, sent to the server on reconnect so context carries over. */
export type Turn = { role: "user" | "assistant"; text: string };

/** What realtime-session returns. */
export type LiveSessionKey = {
  client_secret: string;
  expires_at: number;
  model: string;
  provider: "gemini";
  websocket_url: string;
};
