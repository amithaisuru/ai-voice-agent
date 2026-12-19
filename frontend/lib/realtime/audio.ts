// Audio in and out for a Gemini Live session.
//
// Gemini takes raw 16-bit PCM at 16 kHz and returns raw 16-bit PCM at 24 kHz,
// both base64 in JSON. Capture runs in an AudioWorklet that resamples the mic
// to 16 kHz; playback schedules each returned chunk back to back. Unlike
// WebRTC, the server can't cut audio the browser already buffered, so a
// barge-in must flush() the queue here.

const INPUT_RATE = 16_000;
const OUTPUT_RATE = 24_000;
// 40 ms of 16 kHz audio per message.
const CHUNK_SAMPLES = 640;
// Gaps shorter than this between chunks don't count as the assistant stopping.
const PLAYBACK_IDLE_MS = 300;

const CAPTURE_WORKLET = `
class Pcm16Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / ${INPUT_RATE};
    this.pos = 0;
    this.prev = 0;
    this.buf = new Int16Array(${CHUNK_SAMPLES});
    this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch || ch.length === 0) return true;
    // Linear interpolation over [prev, ...ch]; index 0 is the last sample of the previous block.
    let pos = this.pos;
    while (pos < ch.length) {
      const i = Math.floor(pos);
      const a = i === 0 ? this.prev : ch[i - 1];
      const s = Math.max(-1, Math.min(1, a + (ch[i] - a) * (pos - i)));
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.buf.length) {
        this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
        this.buf = new Int16Array(${CHUNK_SAMPLES});
        this.n = 0;
      }
      pos += this.ratio;
    }
    this.pos = pos - ch.length;
    this.prev = ch[ch.length - 1];
    return true;
  }
}
registerProcessor("pcm16-capture", Pcm16Capture);
`;

export const INPUT_MIME_TYPE = `audio/pcm;rate=${INPUT_RATE}`;

export class AudioIO {
  private readonly context: AudioContext;
  private readonly output: GainNode;
  private readonly destination: MediaStreamAudioDestinationNode;
  private sources = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  private playing = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private capture: { source: MediaStreamAudioSourceNode; node: AudioWorkletNode; sink: GainNode } | null = null;

  /** Receives each 40 ms chunk of 16 kHz PCM from the mic. */
  onChunk: ((pcm: ArrayBuffer) => void) | null = null;
  /** The assistant's voice started or stopped playing. */
  onPlaying: ((playing: boolean) => void) | null = null;

  /**
   * Call synchronously in a click handler: Safari and mobile browsers only
   * let an AudioContext play sound if it was resumed during a user gesture.
   */
  constructor() {
    this.context = new AudioContext();
    void this.context.resume().catch(() => {});
    this.output = this.context.createGain();
    this.destination = this.context.createMediaStreamDestination();
    this.output.connect(this.context.destination);
    this.output.connect(this.destination); // For the visualizer.
  }

  /** The assistant's voice as a stream, for visualizers. */
  get remoteStream(): MediaStream {
    return this.destination.stream;
  }

  async startCapture(mic: MediaStream) {
    if (this.capture) return;
    const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "text/javascript" }));
    try {
      await this.context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const source = this.context.createMediaStreamSource(mic);
    const node = new AudioWorkletNode(this.context, "pcm16-capture", { numberOfInputs: 1, numberOfOutputs: 1 });
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => this.onChunk?.(e.data);
    // Some browsers only run nodes connected to the output; keep it silent.
    const sink = this.context.createGain();
    sink.gain.value = 0;
    source.connect(node).connect(sink).connect(this.context.destination);
    this.capture = { source, node, sink };
  }

  /** Queues one base64 chunk of 24 kHz 16-bit PCM from the model. */
  play(base64: string) {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const samples = new Int16Array(bytes.buffer, 0, bytes.byteLength >> 1);
    if (samples.length === 0) return;
    const buffer = this.context.createBuffer(1, samples.length, OUTPUT_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 0x8000;

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.output);
    const startAt = Math.max(this.context.currentTime, this.nextStart);
    source.start(startAt);
    this.nextStart = startAt + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
      if (this.sources.size === 0) this.scheduleIdle();
    };
    this.setPlaying(true);
  }

  /** Stops the assistant's voice at once and drops everything queued (barge-in). */
  flush() {
    this.sources.forEach((source) => {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
      source.disconnect();
    });
    this.sources.clear();
    this.nextStart = 0;
    this.setPlaying(false);
  }

  close() {
    this.flush();
    this.onChunk = null;
    this.onPlaying = null;
    if (this.capture) {
      this.capture.node.port.onmessage = null;
      this.capture.source.disconnect();
      this.capture.node.disconnect();
      this.capture.sink.disconnect();
      this.capture = null;
    }
    void this.context.close().catch(() => {});
  }

  private scheduleIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.sources.size === 0) this.setPlaying(false);
    }, PLAYBACK_IDLE_MS);
  }

  private setPlaying(playing: boolean) {
    if (playing && this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (playing === this.playing) return;
    this.playing = playing;
    this.onPlaying?.(playing);
  }
}

export function encodeBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
