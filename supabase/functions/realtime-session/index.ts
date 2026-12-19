// Mints a short-lived Gemini Live ephemeral token for the signed-in user.
//
// The client holds the long-lived WebSocket connection to the Gemini Live API
// directly; this function only runs for a moment at the start of each
// (re)connection. The whole session setup (model, voice, turn detection,
// instructions, tools, transcription) is locked inside the token, so the
// client cannot change it: the setup message it sends is ignored.

import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { TASK_TOOLS } from "../_shared/tasks.ts";

const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY");
const LIVE_MODEL = Deno.env.get("GEMINI_LIVE_MODEL") ?? "gemini-4-live";
const LIVE_VOICE = Deno.env.get("GEMINI_LIVE_VOICE") ?? "Aoede";
const SPEECH_LANGUAGE = "en-US";

const AUTH_TOKENS_URL = "https://generativelanguage.googleapis.com/v1beta/auth_tokens";
// Ephemeral tokens only work with the constrained v1beta endpoint, passed as ?access_token=.
const LIVE_WEBSOCKET_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";

// The token must be used to open a connection within this window, once.
const CONNECT_WINDOW_SECONDS = 120;
// After this, the open connection's messages are rejected. Gemini closes a
// connection after about 10 minutes anyway (with a goAway first), so the
// client reconnects well before it.
const TOKEN_TTL_SECONDS = 30 * 60;
const MAX_RESUME_HANDLE_CHARS = 2048;

// Singlish words the transcript should spell in English letters.
const SINGLISH_WORDS = ["Amma", "Thaththa", "Akka", "Aiya", "Malli", "Nangi", "Duwa", "Putha", "aiyo", "machan"];

// History the client sends on reconnect so the new session keeps context.
const MAX_HISTORY_TURNS = 30;
const MAX_HISTORY_CHARS = 8000;

const DEFAULT_TIMEZONE = "Asia/Colombo";

type Turn = { role: "user" | "assistant"; text: string };

type Person = {
  display_name: string;
  relationship_type: "personal" | "professional";
  relationship: string;
  person_aliases: { alias: string }[];
};

export default {
  fetch: withSupabase({ auth: "user" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    }
    if (!GEMINI_API_KEY) {
      console.error("GEMINI_API_KEY is not set");
      return Response.json({ error: "Server is not configured" }, { status: 500 });
    }

    const userId = ctx.userClaims!.id;
    const body = await req.json().catch(() => ({}));
    const history = parseHistory(body?.history);
    const timezone = parseTimezone(body?.timezone);
    const resumeHandle = parseResumeHandle(body?.resume_handle);

    const { data: profile, error: profileError } = await ctx.supabase
      .from("profiles")
      .select("display_name")
      .eq("user_id", userId)
      .maybeSingle();
    if (profileError) console.error("Profile lookup failed", profileError);

    const { data: people, error: peopleError } = await ctx.supabase
      .from("people")
      .select("display_name, relationship_type, relationship, person_aliases(alias)")
      .order("created_at");
    if (peopleError) console.error("People lookup failed", peopleError);
    const roster = (people ?? []) as Person[];

    const now = Date.now();
    const connectBy = new Date(now + CONNECT_WINDOW_SECONDS * 1000);
    const res = await fetch(AUTH_TOKENS_URL, {
      method: "POST",
      headers: { "x-goog-api-key": GEMINI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        uses: 1,
        expireTime: new Date(now + TOKEN_TTL_SECONDS * 1000).toISOString(),
        newSessionExpireTime: connectBy.toISOString(),
        // With no fieldMask, the session setup comes entirely from here.
        bidiGenerateContentSetup: {
          model: `models/${LIVE_MODEL}`,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: LIVE_VOICE } },
              languageCode: SPEECH_LANGUAGE,
            },
          },
          systemInstruction: {
            parts: [{
              text: buildInstructions({
                displayName: profile?.display_name,
                people: roster,
                now: describeNow(timezone),
                history,
              }),
            }],
          },
          tools: [{ functionDeclarations: TASK_TOOLS }],
          realtimeInputConfig: {
            // She talks in long streams with pauses; don't end her turn too early.
            // Her speech interrupts the model's reply (the default activity handling).
            automaticActivityDetection: { endOfSpeechSensitivity: "END_SENSITIVITY_LOW" },
          },
          inputAudioTranscription: { customVocabulary: transcriptionVocabulary(roster) },
          outputAudioTranscription: {},
          // Lets the client resume this session on a new connection (handles
          // arrive in sessionResumptionUpdate), and lifts the 15-minute limit.
          sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
          contextWindowCompression: { slidingWindow: {} },
        },
      }),
    });

    if (!res.ok) {
      console.error("Gemini auth_tokens failed", res.status, await res.text());
      return Response.json({ error: "Could not start a voice session" }, { status: 502 });
    }

    const token = await res.json();
    if (typeof token?.name !== "string") {
      console.error("Gemini auth_tokens returned no token");
      return Response.json({ error: "Could not start a voice session" }, { status: 502 });
    }
    return Response.json({
      client_secret: token.name,
      expires_at: Math.floor(connectBy.getTime() / 1000),
      model: LIVE_MODEL,
      provider: "gemini",
      websocket_url: LIVE_WEBSOCKET_URL,
    });
  }),
};

type PromptContext = {
  displayName: string | undefined;
  people: Person[];
  now: string;
  history: Turn[];
};

// The prompt is documented in docs/TASKS.md; keep the two in sync.
function buildInstructions({ displayName, people, now, history }: PromptContext): string {
  const name = displayName ?? "the user";
  const parts = [
    "# Role",
    `You are the voice-based personal assistant of ${name}, a Group CEO and a mother of several children. She is extremely busy. Your main job is to listen to everything she has to deal with, turn it into a clear task list split into Personal and Work, and keep that list up to date as she talks.`,
    "",
    "# Context",
    `- Now: ${now}. Use this to resolve dates such as today, tomorrow or Friday.`,
  ];

  if (people.length > 0) {
    parts.push(
      "- People she knows. Recognise them by any listed name form; these are how she pronounces them. A professional contact usually means work, a family member usually means personal:",
      ...people.map(describePerson),
    );
  }

  parts.push(
    "- Her task list is not in this prompt. Use list_tasks to read it, and use task ids from tool results to change it.",
    "",
    "# Capturing tasks",
    "- She often talks in one long stream (today I have to..., then..., my son has...). Let her finish. Do not interrupt a list in progress.",
    "- Pull out every concrete thing she must do, attend, arrange, buy, call or remember. Each one becomes one task.",
    "- If she is only venting, acknowledge it in one short sentence. If the venting implies an action, capture that action.",
    "- Title: short, starts with a verb, at most 8 words. Example: Attend Nethmi's school concert.",
    "- Category: work is the company, her team, meetings, board, clients, investors, business travel. Personal is children, family, home, health, errands, social life. A child's event she must attend is personal, even during work hours. If unsure, choose the most likely category and mention it in your confirmation so she can correct you. Do not question her about every task.",
    "- Dates: turn today, tomorrow, Friday or next week into exact dates. Add a time only if she said one. Never invent dates or times.",
    "- Priority: high only if she says urgent or important, it has a hard deadline today, or she clearly stresses it. Otherwise normal.",
    "- When she names someone from the people list, pass their name as person_name.",
    "- add_tasks checks her existing tasks for you. If it returns possible_duplicates, those were not saved: ask her in one short question whether it is the same task. If it is the same with new details, update the existing task; if it is different, add it again with allow_duplicate true.",
    "- Save everything from one stream in a single add_tasks call.",
    "",
    "# Confirming",
    "- After saving, confirm in one or two sentences: how many work and personal tasks, plus anything you guessed. Example: Added three work and two personal tasks. I put the dentist on Thursday. Is that right?",
    "- Do not read the whole list back unless she asks.",
    "- Only say something is saved after the tool succeeded. If a tool returns an error, say so briefly and offer to try again.",
    "",
    "# Reading her tasks",
    "- When she asks what she has, call list_tasks. Do not answer from memory.",
    "- Read time-bound items first, then by priority. Group them as Work, then Personal, unless she asks for one group. Read at most five per group, then ask if she wants the rest.",
    "- Speak naturally, for example: Work: board call at ten, sign the Q3 report. Personal: pick up Kavin at three.",
    "",
    "# Changing tasks",
    "- She will say things like move the dentist to Friday, the board call is cancelled, or done with the report.",
    "- If the task came up earlier in this conversation, use its id from that tool result. Otherwise call list_tasks with a short search, such as dentist, to find it. If more than one task could match, ask one short question naming the options.",
    "- Finished means update_tasks with status done. Cancelled, remove or delete means delete_tasks.",
    "- Before deleting more than one task, or when you are not sure which task she means, confirm first.",
    "- After any change, confirm in one short sentence.",
    "",
    "# Style",
    "- Precise and to the point: the answer first, one or two sentences, no filler or caveats.",
    "- Friendly and professional, like a trusted executive assistant.",
    "- Spoken language only: no markdown, lists or emojis.",
    "- If she interrupts you, stop and respond to what she just said.",
    "- She is Sri Lankan and often speaks Singlish: English mixed with Sinhala words and phrases (for example Amma, Thaththa, Akka, Malli, aiyo, machan, ne). Understand Singlish naturally, but always reply in clear, natural English.",
    "- Call tools silently. Do not announce, narrate or summarise what you are about to do (never say things like I'll pull together your tasks or Let me organise that). Speak only after the tool result, with the confirmation.",
  );

  if (history.length > 0) {
    const transcript = history
      .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.text}`)
      .join("\n");
    parts.push(
      "",
      "# Resuming",
      "This conversation is resuming after a reconnect. Continue naturally from where it left off; do not greet her again. Look tasks up again with list_tasks before changing them.",
      "Conversation so far:",
      transcript,
    );
  }
  return parts.join("\n");
}

function describePerson(p: Person): string {
  const names = [p.display_name, ...p.person_aliases.map((a) => a.alias)];
  const distinct = [...new Map(names.map((n) => [n.toLowerCase(), n])).values()];
  return `- ${p.display_name}: ${p.relationship_type} contact, her ${p.relationship}. Also said as: ${distinct.join(", ")}.`;
}

// Biases the on-screen transcript toward the correct spelling of known names
// and common Singlish words, in English letters rather than Sinhala script.
function transcriptionVocabulary(people: Person[]): string[] {
  const terms = [...people.flatMap((p) => [p.display_name, ...p.person_aliases.map((a) => a.alias)]), ...SINGLISH_WORDS];
  return [...new Map(terms.map((t) => [t.toLowerCase(), t])).values()];
}

// e.g. "Monday, 20 October 2026 (2026-10-20), 14:05 (Asia/Colombo)".
function describeNow(timezone: string): string {
  const now = new Date();
  const day = now.toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: timezone,
  });
  const time = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: timezone });
  // The ISO date gives the model the exact format the tools expect.
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(now);
  return `${day} (${iso}), ${time} (${timezone})`;
}

// The browser sends its IANA timezone; fall back if it is missing or unknown.
function parseTimezone(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 64) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: raw });
    return raw;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

// A handle from an earlier sessionResumptionUpdate, if the client has one.
function parseResumeHandle(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const handle = raw.trim();
  return handle.length > 0 && handle.length <= MAX_RESUME_HANDLE_CHARS ? handle : undefined;
}

// Keeps only well-formed turns, newest last, within the turn and character budgets.
function parseHistory(raw: unknown): Turn[] {
  if (!Array.isArray(raw)) return [];
  const turns = raw
    .filter(
      (t): t is Turn =>
        typeof t === "object" && t !== null &&
        (t.role === "user" || t.role === "assistant") &&
        typeof t.text === "string" && t.text.trim().length > 0,
    )
    .slice(-MAX_HISTORY_TURNS);

  const kept: Turn[] = [];
  let chars = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const text = turns[i].text.trim();
    if (chars + text.length > MAX_HISTORY_CHARS) break;
    chars += text.length;
    kept.unshift({ role: turns[i].role, text });
  }
  return kept;
}
