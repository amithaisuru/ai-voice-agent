import { encodeBase64, INPUT_MIME_TYPE, type AudioIO } from "./audio";
import type {
  GeminiFunctionResponse,
  GeminiServerMessage,
  LiveSessionKey,
  VoiceEvent,
} from "./events";

const CONNECT_TIMEOUT_MS = 15_000;

type Handlers = {
  onEvent: (event: VoiceEvent) => void;
  /** A handle to resume this session on a new connection. */
  onResumeHandle: (handle: string) => void;
  /** The server will close this connection in about this many ms. */
  onGoAway: (timeLeftMs: number) => void;
  /** The connection dropped unexpectedly. Not called after close(). */
  onDisconnect: (reason: string) => void;
};

/**
 * One WebSocket connection to a Gemini Live session. The session setup is
 * locked inside the ephemeral token, so the setup message only names the
 * model. Audio in and out goes through the caller's AudioIO, which outlives
 * reconnects.
 */
export class LiveClient {
  private ws: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private readonly decoder = new TextDecoder();

  constructor(
    private readonly audio: AudioIO,
    private readonly handlers: Handlers,
  ) {}

  /** Opens the connection and resolves once the server confirms the setup. */
  async connect(key: LiveSessionKey): Promise<void> {
    const ws = new WebSocket(`${key.websocket_url}?access_token=${encodeURIComponent(key.client_secret)}`);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    let setupDone!: () => void;
    let setupFailed!: (err: Error) => void;
    const setup = new Promise<void>((resolve, reject) => {
      setupDone = resolve;
      setupFailed = reject;
    });
    setup.catch(() => {}); // Surfaced via the timeout race below.

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ setup: { model: `models/${key.model}` } }));
    });
    ws.addEventListener("message", (e) => {
      const message = this.parse(e.data);
      if (!message) return;
      if (message.setupComplete && !this.ready) {
        this.ready = true;
        setupDone();
      }
      this.handle(message);
    });
    ws.addEventListener("close", (e) => {
      // Gemini puts the reason for rejecting a session in the close frame.
      const reason = `Voice connection closed (${e.code}${e.reason ? `: ${e.reason}` : ""})`;
      if (!this.ready) setupFailed(new Error(reason));
      else this.drop(reason);
    });

    await withTimeout(setup, CONNECT_TIMEOUT_MS, "Timed out connecting to the voice service");
  }

  /** Sends one chunk of 16 kHz PCM from the mic. */
  sendAudio(pcm: ArrayBuffer) {
    this.sendJson({ realtimeInput: { audio: { mimeType: INPUT_MIME_TYPE, data: encodeBase64(pcm) } } });
  }

  /** Tells the server the mic paused (muted), so it doesn't wait for more audio. */
  sendAudioStreamEnd() {
    this.sendJson({ realtimeInput: { audioStreamEnd: true } });
  }

  /** Returns tool results. False if the connection is not open. */
  sendToolResponse(functionResponses: GeminiFunctionResponse[]): boolean {
    return this.sendJson({ toolResponse: { functionResponses } });
  }

  close() {
    this.closed = true;
    this.ready = false;
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) this.ws.close(1000);
    this.ws = null;
  }

  private sendJson(message: unknown): boolean {
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  private parse(data: unknown): GeminiServerMessage | null {
    try {
      const text = typeof data === "string" ? data : this.decoder.decode(data as ArrayBuffer);
      return JSON.parse(text) as GeminiServerMessage;
    } catch (err) {
      console.error("Unreadable voice message", err);
      return null;
    }
  }

  private handle(message: GeminiServerMessage) {
    const emit = this.handlers.onEvent;

    if (message.error) console.warn("Voice service error", message.error);

    const content = message.serverContent;
    if (content) {
      if (content.interrupted) {
        // The user barged in: stop what's playing; the rest of the reply is discarded.
        this.audio.flush();
        emit({ type: "interrupted" });
      }
      if (content.inputTranscription?.text) emit({ type: "user_transcript", text: content.inputTranscription.text });
      for (const part of content.modelTurn?.parts ?? []) {
        if (part.inlineData?.data && part.inlineData.mimeType?.startsWith("audio/")) {
          this.audio.play(part.inlineData.data);
        }
      }
      if (content.outputTranscription?.text) {
        emit({ type: "assistant_transcript", text: content.outputTranscription.text });
      }
      if (content.turnComplete) emit({ type: "turn_complete" });
    }

    if (message.voiceActivity?.type) {
      emit({ type: "user_activity", speaking: message.voiceActivity.type === "ACTIVITY_START" });
    }
    if (message.toolCall?.functionCalls?.length) {
      emit({ type: "tool_call", calls: message.toolCall.functionCalls });
    }
    if (message.toolCallCancellation?.ids?.length) {
      emit({ type: "tool_call_cancelled", ids: message.toolCallCancellation.ids });
    }
    const resumption = message.sessionResumptionUpdate;
    if (resumption?.resumable && resumption.newHandle) this.handlers.onResumeHandle(resumption.newHandle);
    if (message.goAway) this.handlers.onGoAway(parseDuration(message.goAway.timeLeft));
  }

  private drop(reason: string) {
    if (this.closed) return;
    this.close();
    this.handlers.onDisconnect(reason);
  }
}

// Protobuf JSON durations look like "12s" or "1.5s".
function parseDuration(value: string | undefined): number {
  const seconds = Number.parseFloat(value ?? "");
  return Number.isFinite(seconds) ? seconds * 1000 : 0;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
