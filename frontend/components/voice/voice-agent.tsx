"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowUpRight,
  AudioLines,
  ChevronDown,
  Loader2,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { AppNav, Brand } from "@/components/app-nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useVoiceAgent } from "@/hooks/use-voice-agent";
import { ConnectionSound } from "@/lib/realtime/connection-sound";
import type { Activity } from "@/lib/realtime/conversation";
import type { SessionStatus } from "@/lib/realtime/session-manager";
import { createClient } from "@/lib/supabase/client";
import { SessionTasks } from "./session-tasks";
import { Transcript } from "./transcript";
import { VoiceOrb } from "./voice-orb";

const ACTIVITY_LABELS: Record<Activity, string> = {
  listening: "I'm listening. Take your time.",
  user_speaking: "Go on, I'm listening…",
  thinking: "Putting it all together…",
  assistant_speaking: "You can interrupt me anytime.",
};

function statusLabel(
  status: SessionStatus,
  activity: Activity,
  muted: boolean,
  updatingTasks: boolean,
) {
  if (status === "connecting")
    return "Allow microphone access if your browser asks.";
  if (status === "reconnecting")
    return "Finding our connection again. Hold on a moment.";
  if (status === "error") return "Couldn't connect. Tap the mic to try again.";
  if (status === "idle") return "Tap the mic. We'll take it from there.";
  if (muted) return "Your mic is off. Tap to unmute.";
  return updatingTasks && activity === "listening"
    ? "Taking care of your tasks…"
    : ACTIVITY_LABELS[activity];
}

export function VoiceAgent({ displayName }: { displayName: string }) {
  const router = useRouter();
  const agent = useVoiceAgent();
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [showTranscript, setShowTranscript] = useState(false);
  const sound = useRef<ConnectionSound | null>(null);
  const inSession = ["connecting", "live", "reconnecting"].includes(
    agent.status,
  );
  const connecting =
    agent.status === "connecting" || agent.status === "reconnecting";
  const live = agent.status === "live";
  const latest = agent.items.findLast((item) => item.text.trim());

  useEffect(() => {
    if (live && soundEnabled) sound.current?.connected();
    if (agent.status === "idle" || agent.status === "error" || !soundEnabled)
      sound.current?.dispose();
  }, [agent.status, live, soundEnabled]);
  useEffect(() => () => sound.current?.dispose(), []);

  function start() {
    if (soundEnabled) {
      sound.current ??= new ConnectionSound();
      sound.current.prepare();
    }
    agent.start();
  }
  function stop() {
    sound.current?.dispose();
    agent.stop();
  }
  async function signOut() {
    stop();
    const { error } = await createClient().auth.signOut();
    if (error) return;
    router.replace("/login");
    router.refresh();
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <Brand />
        <AppNav active="/" onNavigate={stop} />
        <Button
          variant="ghost"
          size="icon"
          className="size-11 rounded-full text-muted-foreground"
          onClick={signOut}
          aria-label="Sign out"
          title="Sign out"
        >
          <LogOut className="size-[18px]" />
        </Button>
      </header>
      <div className="page-intro">
        <p className="eyebrow mb-3">YOUR SPACE TO THINK OUT LOUD</p>
        <h1>
          A little less on your mind<span className="text-blue-400">.</span>
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
          Hey {displayName}, let&apos;s turn your thoughts into a plan.
        </p>
      </div>
      <div className="voice-layout">
        <div className="min-w-0">
          <section
            className="voice-card"
            data-state={agent.status}
            aria-label="Voice conversation"
          >
            <div className="relative z-10 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-xs font-medium text-blue-200/80">
                <AudioLines className="size-4" /> VOICE SPACE
              </span>
              <div className="flex items-center gap-2">
                <Badge
                  variant="outline"
                  className="session-badge"
                  data-status={agent.status}
                >
                  <span className="status-dot" />
                  {connecting
                    ? agent.status === "reconnecting"
                      ? "Reconnecting"
                      : "Connecting"
                    : live
                      ? agent.muted
                        ? "Mic off"
                        : "Live session"
                      : agent.status === "error"
                        ? "Try again"
                        : "Ready when you are"}
                </Badge>
                {inSession && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-9 rounded-full"
                    onClick={stop}
                    aria-label="End conversation"
                  >
                    <X className="size-4" />
                  </Button>
                )}
              </div>
            </div>
            <div className="voice-thought relative z-10">
              <p className="mb-3 text-xs text-blue-200/60">
                {connecting
                  ? "ONE MOMENT"
                  : latest && inSession
                    ? latest.role === "user"
                      ? "YOU"
                      : "YOUR ASSISTANT"
                    : "A CLEARER DAY STARTS HERE"}
              </p>
              <h2 className="voice-headline">
                {connecting ? (
                  agent.status === "reconnecting" ? (
                    "Let's pick up where we left off."
                  ) : (
                    "Making a little space for you…"
                  )
                ) : latest && inSession ? (
                  latest.text
                ) : live ? (
                  <>
                    I&apos;m here.
                    <br />
                    <span className="text-white">
                      What&apos;s on your mind?
                    </span>
                  </>
                ) : (
                  <>
                    Big thoughts.
                    <br />
                    <span className="text-white">Just say them.</span>
                  </>
                )}
              </h2>
              {!inSession && (
                <p className="mt-4 max-w-72 text-sm leading-relaxed text-blue-100/60">
                  The to-dos, the little reminders, the things you don&apos;t
                  want to forget.
                </p>
              )}
            </div>
            <VoiceOrb
              micStream={agent.micStream}
              remoteStream={agent.remoteStream}
              activity={agent.activity}
              live={live}
              muted={agent.muted}
              connecting={connecting}
            />
            <div className="voice-controls relative z-10">
              <Button
                variant="ghost"
                size="icon"
                className="voice-secondary-control"
                onClick={() => setSoundEnabled((value) => !value)}
                aria-label={
                  soundEnabled
                    ? "Turn connection sound off"
                    : "Turn connection sound on"
                }
                aria-pressed={soundEnabled}
                title={
                  soundEnabled ? "Connection sound on" : "Connection sound off"
                }
              >
                {soundEnabled ? (
                  <Volume2 className="size-[19px]" />
                ) : (
                  <VolumeX className="size-[19px]" />
                )}
              </Button>
              <Button
                size="icon"
                className="mic-button"
                data-connecting={connecting}
                data-muted={live && agent.muted}
                onClick={connecting ? stop : live ? agent.toggleMute : start}
                aria-label={
                  connecting
                    ? "Cancel connection"
                    : live
                      ? agent.muted
                        ? "Unmute microphone"
                        : "Mute microphone"
                      : "Start talking"
                }
                aria-pressed={live ? agent.muted : undefined}
              >
                {connecting ? (
                  <Loader2 className="size-7 animate-spin" />
                ) : live && agent.muted ? (
                  <MicOff className="size-7" />
                ) : (
                  <Mic className="size-7" strokeWidth={1.7} />
                )}
              </Button>
              {inSession ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="voice-secondary-control text-rose-200"
                  onClick={stop}
                  aria-label="End session"
                  title="End session"
                >
                  <PhoneOff className="size-[19px]" />
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="icon"
                  className="voice-secondary-control"
                  onClick={() => setShowTranscript((value) => !value)}
                  aria-label="Toggle conversation transcript"
                  aria-expanded={showTranscript}
                  aria-controls="conversation-transcript"
                  title="Conversation transcript"
                >
                  <MessageSquare className="size-[19px]" />
                </Button>
              )}
            </div>
            <div
              className="relative z-10 mt-5 min-h-10 text-center"
              role="status"
              aria-live="polite"
            >
              <p className="text-xs leading-relaxed text-blue-100/75">
                {statusLabel(
                  agent.status,
                  agent.activity,
                  agent.muted,
                  agent.updatingTasks,
                )}
              </p>
              {connecting && (
                <span className="connection-progress mt-3" aria-hidden="true">
                  <span />
                </span>
              )}
            </div>
          </section>
          <div className="mt-4 flex items-center justify-between gap-3 px-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-2">
              <AudioLines className="size-3.5 shrink-0 text-blue-400" /> Speak
              naturally. No perfect words needed.
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-10 shrink-0 text-xs"
              onClick={() => setShowTranscript((value) => !value)}
              aria-expanded={showTranscript}
              aria-controls="conversation-transcript"
            >
              Transcript{" "}
              <ChevronDown
                className={`size-3.5 transition-transform ${showTranscript ? "rotate-180" : ""}`}
              />
            </Button>
          </div>
          <section
            id="conversation-transcript"
            hidden={!showTranscript}
            className="surface-panel mt-3 p-5"
          >
            <h2 className="mb-5 flex items-center gap-2 text-sm font-medium">
              <MessageSquare className="size-4 text-blue-400" /> Your
              conversation
            </h2>
            <Transcript items={agent.items} />
          </section>
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <SessionTasks
            tasks={agent.sessionTasks}
            updating={agent.updatingTasks}
            onOpenAll={stop}
          />
          <div className="thought-tip">
            <span className="eyebrow text-blue-300/70">
              START WITH A THOUGHT
            </span>
            <p className="mt-4 text-lg leading-relaxed tracking-tight text-blue-100/85">
              “I have a few things to get done tomorrow. Help me sort them out.”
            </p>
            <div className="mt-5 flex items-center gap-2 text-xs text-muted-foreground">
              <ArrowUpRight className="size-3.5" /> A plan starts with a
              conversation.
            </div>
          </div>
        </div>
      </div>
      <footer className="app-footer">
        A quieter mind. One conversation at a time.
      </footer>
    </div>
  );
}
