"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Mic, RotateCcw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NAME_TAKES } from "@/lib/people";
import { cn } from "@/lib/utils";

// Long enough to say a name, short enough to keep uploads tiny.
const MAX_TAKE_MS = 3_000;

const MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

type Props = {
  name: string;
  disabled?: boolean;
  onComplete: (takes: Blob[]) => void;
};

/** Records the user saying a name NAME_TAKES times, a few seconds per take. */
export function NameRecorder({ name, disabled, onComplete }: Props) {
  const [takes, setTakes] = useState<Blob[]>([]);
  // Mirrors `takes` so the recorder's onstop handler sees the latest list.
  const takesRef = useRef<Blob[]>([]);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => releaseMic(timerRef, recorderRef, streamRef), []);

  function stopEverything() {
    releaseMic(timerRef, recorderRef, streamRef);
  }

  async function startTake() {
    setError(null);
    try {
      streamRef.current ??= await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      setError("Microphone access is needed. Allow it in your browser, or type the name instead.");
      return;
    }

    const mimeType = MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(streamRef.current, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
    recorder.onstop = () => {
      setRecording(false);
      const blob = new Blob(chunks, { type: recorder.mimeType });
      if (blob.size === 0) return;
      const next = [...takesRef.current, blob];
      takesRef.current = next;
      setTakes(next);
      if (next.length === NAME_TAKES) {
        stopEverything();
        onComplete(next);
      }
    };
    recorderRef.current = recorder;
    recorder.start();
    setRecording(true);
    timerRef.current = setTimeout(stopTake, MAX_TAKE_MS);
  }

  function stopTake() {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }

  function reset() {
    stopEverything();
    takesRef.current = [];
    setTakes([]);
    setRecording(false);
  }

  const done = takes.length >= NAME_TAKES;

  return (
    <div className="flex flex-col items-center gap-4 py-2 text-center">
      <p className="text-sm text-muted-foreground">
        Say <span className="font-medium text-foreground">{name}</span> the way you normally do.
        We&apos;ll ask {NAME_TAKES} times.
      </p>

      <div className="flex gap-2" aria-label={`${takes.length} of ${NAME_TAKES} recordings done`}>
        {Array.from({ length: NAME_TAKES }, (_, i) => (
          <span
            key={i}
            className={cn(
              "flex size-8 items-center justify-center rounded-full border text-xs",
              i < takes.length && "border-primary bg-primary text-primary-foreground",
              i === takes.length && recording && "animate-pulse border-primary",
            )}
          >
            {i < takes.length ? <Check className="size-4" /> : i + 1}
          </span>
        ))}
      </div>

      {!done &&
        (recording ? (
          <Button size="lg" variant="destructive" onClick={stopTake}>
            <Square data-icon="inline-start" />
            Listening… tap when done
          </Button>
        ) : (
          <Button size="lg" onClick={startTake} disabled={disabled}>
            <Mic data-icon="inline-start" />
            {takes.length === 0 ? "Start recording" : `Record again (${takes.length + 1} of ${NAME_TAKES})`}
          </Button>
        ))}

      {takes.length > 0 && !recording && (
        <Button variant="ghost" size="sm" onClick={reset} disabled={disabled}>
          <RotateCcw data-icon="inline-start" />
          Start over
        </Button>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function releaseMic(
  timerRef: { current: ReturnType<typeof setTimeout> | null },
  recorderRef: { current: MediaRecorder | null },
  streamRef: { current: MediaStream | null },
) {
  if (timerRef.current) clearTimeout(timerRef.current);
  if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  streamRef.current?.getTracks().forEach((t) => t.stop());
  streamRef.current = null;
}
