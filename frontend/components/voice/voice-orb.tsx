"use client";

import { useEffect, useRef } from "react";
import type { Activity } from "@/lib/realtime/conversation";

type Props = {
  micStream: MediaStream | null;
  remoteStream: MediaStream | null;
  activity: Activity;
  live: boolean;
  muted: boolean;
  connecting: boolean;
};

/** Layered sound waves respond to both voices without changing audio playback. */
export function VoiceOrb({
  micStream,
  remoteStream,
  activity,
  live,
  muted,
  connecting,
}: Props) {
  const waveRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const streams = [muted ? null : micStream, remoteStream].filter(
      (s): s is MediaStream => s !== null,
    );
    const wave = waveRef.current;
    if (!wave || streams.length === 0 || !live) return;
    let context: AudioContext;
    try {
      context = new AudioContext();
    } catch {
      return;
    }
    void context.resume().catch(() => {});
    // Clones avoid interfering with the remote audio element in Safari.
    const clones = streams.flatMap((stream) =>
      stream.getAudioTracks().map((track) => track.clone()),
    );
    const sources: MediaStreamAudioSourceNode[] = [];
    const analysers = clones.map((track) => {
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      const source = context.createMediaStreamSource(new MediaStream([track]));
      source.connect(analyser);
      sources.push(source);
      return analyser;
    });
    const samples = new Uint8Array(512);
    let level = 0;
    let frame = 0;
    const tick = () => {
      let peak = 0;
      for (const analyser of analysers) {
        analyser.getByteTimeDomainData(samples);
        for (const sample of samples)
          peak = Math.max(peak, Math.abs(sample - 128) / 128);
      }
      level = peak > level ? peak : level * 0.92;
      wave.style.setProperty("--level", level.toFixed(3));
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(frame);
      wave.style.setProperty("--level", "0");
      sources.forEach((source) => source.disconnect());
      analysers.forEach((analyser) => analyser.disconnect());
      clones.forEach((track) => track.stop());
      void context.close().catch(() => {});
    };
  }, [micStream, remoteStream, live, muted]);

  return (
    <div
      ref={waveRef}
      className="voice-wave"
      data-live={live}
      data-muted={muted}
      data-connecting={connecting}
      data-activity={activity}
      aria-hidden="true"
    >
      <div className="wave-halo" />
      <svg viewBox="0 0 600 180" fill="none" preserveAspectRatio="none">
        <defs>
          <linearGradient id="wave-blue">
            <stop stopColor="#4385ff" stopOpacity="0" />
            <stop offset=".3" stopColor="#4d92ff" />
            <stop offset=".5" stopColor="#bcddff" />
            <stop offset=".7" stopColor="#4d92ff" />
            <stop offset="1" stopColor="#4385ff" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="wave-white">
            <stop stopColor="#a3c6ff" stopOpacity="0" />
            <stop offset=".38" stopColor="#d3e8ff" />
            <stop offset=".5" stopColor="white" />
            <stop offset=".62" stopColor="#d3e8ff" />
            <stop offset="1" stopColor="#a3c6ff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <g className="wave-paths">
          <path
            className="wave-line wave-line-1"
            d="M0 90 C50 90 65 60 100 80 S160 135 200 86 S250 12 290 70 S340 155 385 92 S440 50 485 80 S550 100 600 90"
          />
          <path
            className="wave-line wave-line-2"
            d="M0 90 C55 90 70 115 110 98 S160 55 200 92 S250 165 295 105 S345 15 390 87 S445 120 490 95 S555 85 600 90"
          />
          <path
            className="wave-line wave-line-3"
            d="M0 90 C60 90 70 80 110 90 S155 125 200 91 S260 45 300 87 S355 125 400 93 S450 68 490 86 S550 93 600 90"
          />
          <path
            className="wave-line wave-line-4"
            d="M0 90 C60 90 90 105 130 93 S180 65 220 90 S270 125 310 94 S360 60 400 88 S460 110 500 93 S560 88 600 90"
          />
          <path
            className="wave-line wave-line-main"
            d="M0 90 C65 90 85 72 125 88 S180 112 220 89 S270 61 310 87 S365 112 405 91 S455 72 495 88 S555 94 600 90"
          />
        </g>
      </svg>
    </div>
  );
}
