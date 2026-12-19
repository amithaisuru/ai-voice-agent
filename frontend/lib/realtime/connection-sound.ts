/** A quiet two-note cue, unlocked by the start gesture and played once per session. */
export class ConnectionSound {
  private context: AudioContext | null = null;
  private pending = false;

  prepare() {
    this.dispose();
    try {
      this.context = new AudioContext();
      this.pending = true;
      // Run synchronously inside the start click so mobile browsers allow playback.
      void this.context.resume().catch(() => {});
    } catch {
      // Audio feedback is optional; unsupported browsers can still start a call.
      this.pending = false;
    }
  }

  connected() {
    const context = this.context;
    if (!this.pending || !context) return;
    this.pending = false;
    if (context.state !== "running") return;
    const start = context.currentTime;
    [660, 880].forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = start + index * 0.12;
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.075, at + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.32);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
    });
  }

  dispose() {
    this.pending = false;
    if (this.context && this.context.state !== "closed")
      void this.context.close().catch(() => {});
    this.context = null;
  }
}
