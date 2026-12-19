// Turns a few short recordings of the user saying a name into text spellings.
//
// The user says a name the way they normally would (e.g. "Amma") several
// times. Each clip is transcribed, and the distinct spellings come back as
// candidates for the user to confirm. Nothing is stored here; the client saves
// the confirmed aliases itself (RLS applies), and the audio is discarded.

import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY");
const TRANSCRIBE_MODEL = Deno.env.get("GEMINI_TRANSCRIBE_MODEL") ?? "gemini-3.5-flash-lite";
const GENERATE_URL = `https://generativelanguage.googleapis.com/v1beta/models/${TRANSCRIBE_MODEL}:generateContent`;

// The user is Sri Lankan and speaks English mixed with Sinhala ("Singlish").
// Names must come back in English letters, never Sinhala or other scripts.
const LATIN_TEXT = /^[\p{Script=Latin}0-9 .'-]+$/u;

const MAX_CLIPS = 5;
// A few seconds of compressed speech is ~50 KB; this leaves generous headroom.
const MAX_CLIP_BYTES = 1_000_000;
const MAX_ALIAS_CHARS = 60;

// Content type the client sent -> MIME type Gemini lists for audio input.
const GEMINI_AUDIO_TYPES: Record<string, string> = {
  "audio/webm": "audio/webm",
  "audio/mp4": "audio/m4a", // iOS/Safari AAC recordings
  "audio/mpeg": "audio/mp3",
  "audio/ogg": "audio/ogg",
  "audio/wav": "audio/wav",
};

export default {
  fetch: withSupabase({ auth: "user" }, async (req) => {
    if (req.method !== "POST") {
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    }
    if (!GEMINI_API_KEY) {
      console.error("GEMINI_API_KEY is not set");
      return Response.json({ error: "Server is not configured" }, { status: 500 });
    }

    const form = await req.formData().catch(() => null);
    if (!form) return Response.json({ error: "Expected multipart form data" }, { status: 400 });

    const name = String(form.get("name") ?? "").trim().slice(0, 80);
    const clips = form.getAll("clip").filter((c): c is File => c instanceof File);
    if (clips.length === 0 || clips.length > MAX_CLIPS) {
      return Response.json({ error: `Send between 1 and ${MAX_CLIPS} recordings` }, { status: 400 });
    }
    if (clips.some((c) => c.size === 0 || c.size > MAX_CLIP_BYTES)) {
      return Response.json({ error: "A recording is empty or too long" }, { status: 400 });
    }

    const results = await Promise.allSettled(clips.map((clip) => transcribe(clip, name)));
    const texts = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    results
      .filter((r): r is PromiseRejectedResult => r.status === "rejected")
      .forEach((r) => console.error("Transcription failed", r.reason));
    if (texts.length === 0) {
      return Response.json({ error: "Could not transcribe the recordings" }, { status: 502 });
    }

    return Response.json({ candidates: distinctCandidates(texts) });
  }),
};

async function transcribe(clip: File, name: string): Promise<string> {
  const baseType = clip.type.split(";")[0].trim().toLowerCase();
  const mimeType = GEMINI_AUDIO_TYPES[baseType] ?? "audio/webm";
  const data = encodeBase64(new Uint8Array(await clip.arrayBuffer()));

  const res = await fetch(GENERATE_URL, {
    method: "POST",
    headers: { "x-goog-api-key": GEMINI_API_KEY!, "Content-Type": "application/json" },
    body: JSON.stringify({
      // Short clips of a single name are easily misheard (e.g. "Amma" as
      // Japanese), so describe the speaker and ask for English letters only.
      systemInstruction: { parts: [{ text: namePrompt(name) }] },
      contents: [{
        role: "user",
        parts: [
          { inlineData: { mimeType, data } },
          { text: "Transcribe the name in this recording." },
        ],
      }],
      generationConfig: { temperature: 0 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${await res.text()}`);
  const json = await res.json();
  const parts: { text?: unknown }[] = json?.candidates?.[0]?.content?.parts ?? [];
  return parts.map((p) => (typeof p.text === "string" ? p.text : "")).join("").trim();
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function namePrompt(name: string): string {
  const example = name ? `"${name}"` : `"Amma"`;
  return (
    `A Sri Lankan speaker says one name or form of address, such as ${example}. ` +
    "Sinhala and Tamil names and words are written in English letters, " +
    "for example Amma, Thaththa, Akka, Aiya, Nangi, Malli, Duwa, Putha, Kasun, Nimali. " +
    "Write only the name, in English letters. If no name is spoken, write nothing."
  );
}

// Cleans up punctuation, drops non-Latin results, and keeps one spelling per
// case-insensitive match.
function distinctCandidates(texts: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of texts) {
    const alias = raw.replace(/[.,!?;:"“”]+/g, " ").replace(/\s+/g, " ").trim();
    if (!alias || alias.length > MAX_ALIAS_CHARS || !LATIN_TEXT.test(alias)) continue;
    const key = alias.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
  }
  return out;
}
