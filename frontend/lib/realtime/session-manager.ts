import { AudioIO } from "./audio";
import type { GeminiFunctionResponse, LiveSessionKey, Turn, VoiceEvent } from "./events";
import { LiveClient } from "./live-client";

export type SessionStatus = "idle" | "connecting" | "live" | "reconnecting" | "error";

/** Thrown by fetchSessionKey when retrying cannot help (e.g. signed out). */
export class FatalSessionError extends Error {}

type Options = {
  /**
   * Mints an ephemeral token. resumeHandle continues the same Gemini session;
   * history rebuilds context if the handle is missing or no longer valid.
   */
  fetchSessionKey: (history: Turn[], resumeHandle: string | null) => Promise<LiveSessionKey>;
  getHistory: () => Turn[];
  /** True when nobody is speaking and no tool is running, so a planned reconnect won't cut anyone off. */
  isIdle: () => boolean;
  onEvent: (event: VoiceEvent) => void;
  onStatus: (status: SessionStatus) => void;
  onStreams: (streams: { mic: MediaStream | null; remote: MediaStream | null }) => void;
  onError: (message: string) => void;
};

// Gemini closes each connection after about 10 minutes and sends goAway
// first. Reconnect then, preferably while idle. If goAway never comes, start
// looking for an idle moment after this long anyway.
const ROTATE_AFTER_MS = 9 * 60_000;
const ROTATE_GRACE_MS = 45_000;
// Leave time to open the next connection before the server closes this one.
const GO_AWAY_MARGIN_MS = 3_000;
const IDLE_POLL_MS = 1_000;
const MAX_RETRIES = 8;
const MAX_BACKOFF_MS = 30_000;

/**
 * Keeps a voice session alive: owns the mic and audio, (re)connects on drops
 * with backoff, and moves to a new connection (resuming the same Gemini
 * session) before the server closes the current one.
 */
export class SessionManager {
  private mic: MediaStream | null = null;
  private audio: AudioIO | null = null;
  private client: LiveClient | null = null;
  private resumeHandle: string | null = null;
  private running = false;
  private muted = false;
  private retries = 0;
  // Bumped on every connect/stop so stale async work can tell it is outdated.
  private generation = 0;
  private rotating = false;
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly options: Options) {}

  /** Call directly from a click handler so audio playback is allowed (Safari). */
  async start() {
    if (this.running) return;
    this.running = true;
    this.retries = 0;
    this.resumeHandle = null;
    const audio = new AudioIO(); // Must run before the first await.
    this.audio = audio;
    audio.onPlaying = (playing) => {
      if (this.running) this.options.onEvent({ type: "assistant_audio", playing });
    };
    audio.onChunk = (pcm) => {
      if (!this.muted) this.client?.sendAudio(pcm);
    };
    this.options.onStatus("connecting");

    try {
      this.mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      if (!this.running) {
        this.releaseMic();
        return;
      }
      await audio.startCapture(this.mic);
    } catch (err) {
      console.error("Microphone setup failed", err);
      this.fail("Microphone access is needed to talk. Allow it in your browser and try again.");
      return;
    }
    if (!this.running) return;
    this.applyMute();
    await this.connect("connecting");
  }

  stop() {
    this.running = false;
    this.generation++;
    this.clearTimers();
    this.client?.close();
    this.client = null;
    this.resumeHandle = null;
    this.releaseMic();
    this.audio?.close();
    this.audio = null;
    this.options.onStreams({ mic: null, remote: null });
    this.options.onStatus("idle");
  }

  /** Returns tool results to the current connection. False if not connected (e.g. mid-reconnect). */
  sendToolResponse(responses: GeminiFunctionResponse[]): boolean {
    return this.client?.sendToolResponse(responses) ?? false;
  }

  setMuted(muted: boolean) {
    const changed = muted !== this.muted;
    this.muted = muted;
    this.applyMute();
    if (changed && muted) this.client?.sendAudioStreamEnd();
  }

  private async connect(status: "connecting" | "reconnecting") {
    const generation = ++this.generation;
    const isCurrent = () => this.running && generation === this.generation;
    this.clearTimers();
    this.rotating = false;
    this.options.onStatus(status);

    const client = new LiveClient(this.audio!, {
      onEvent: (event) => {
        if (isCurrent()) this.options.onEvent(event);
      },
      onResumeHandle: (handle) => {
        if (isCurrent()) this.resumeHandle = handle;
      },
      onGoAway: (timeLeftMs) => {
        if (!isCurrent()) return;
        const deadline = Date.now() + Math.max(0, timeLeftMs - GO_AWAY_MARGIN_MS);
        this.startRotation(generation, deadline);
      },
      onDisconnect: (reason) => {
        if (isCurrent()) this.handleDrop(reason);
      },
    });

    try {
      const key = await this.options.fetchSessionKey(this.options.getHistory(), this.resumeHandle);
      if (!isCurrent()) return;
      await client.connect(key);
      if (!isCurrent()) {
        client.close();
        return;
      }
      this.client = client;
      this.retries = 0;
      this.options.onStreams({ mic: this.mic, remote: this.audio!.remoteStream });
      this.options.onStatus("live");
      if (this.muted) client.sendAudioStreamEnd();
      this.later(() => this.startRotation(generation, Date.now() + ROTATE_GRACE_MS), ROTATE_AFTER_MS);
    } catch (err) {
      client.close();
      if (!isCurrent()) return;
      if (err instanceof FatalSessionError) {
        this.fail(err.message);
        return;
      }
      console.error("Voice connection failed", err);
      // A stale or rejected handle would fail every retry; fall back to history.
      this.resumeHandle = null;
      this.handleDrop(err instanceof Error ? err.message : "Connection failed");
    }
  }

  private handleDrop(reason: string) {
    this.client?.close();
    this.client = null;
    this.audio?.flush();
    this.retries++;
    if (this.retries > MAX_RETRIES) {
      this.fail(`Lost connection to the voice service (${reason}).`);
      return;
    }
    const delay = Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** (this.retries - 1));
    console.warn(`Voice connection dropped (${reason}); reconnecting in ${delay} ms`);
    this.options.onStatus("reconnecting");
    this.generation++; // Ignore anything still in flight from the dropped connection.
    this.later(() => this.connect("reconnecting"), delay);
  }

  private startRotation(generation: number, deadline: number) {
    if (this.rotating) return;
    this.rotating = true;
    this.rotateWhenIdle(generation, deadline);
  }

  private rotateWhenIdle(generation: number, deadline: number) {
    if (!this.running || generation !== this.generation) return;
    if (this.options.isIdle() || Date.now() >= deadline) {
      this.client?.close();
      this.client = null;
      void this.connect("reconnecting");
    } else {
      this.later(() => this.rotateWhenIdle(generation, deadline), IDLE_POLL_MS);
    }
  }

  private fail(message: string) {
    this.stop();
    this.options.onStatus("error");
    this.options.onError(message);
  }

  private applyMute() {
    this.mic?.getAudioTracks().forEach((track) => (track.enabled = !this.muted));
  }

  private releaseMic() {
    this.mic?.getTracks().forEach((track) => track.stop());
    this.mic = null;
  }

  private later(fn: () => void, ms: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
  }

  private clearTimers() {
    this.timers.forEach(clearTimeout);
    this.timers.clear();
  }
}
