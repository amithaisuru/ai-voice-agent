# Voice Agent: MVP Architecture

A simple Gemini Live–style voice assistant. The user presses start, the agent listens all the time, answers by voice, and can be interrupted mid-sentence. Conversations are saved so context carries across sessions. Users can register **people** (e.g. "Mother", also called "Amma") so the agent understands who they mean.

> **Status:** implemented MVP. Uses the **Gemini Live API** over WebSocket with Supabase Edge Functions and Postgres.
>
> **Task capture** (personal/work tasks by voice, the `tasks` table and the agent tools) is documented in [TASKS.md](TASKS.md). **Edge Function API** contracts and flows are documented in [api/README.md](api/README.md).

---

## 1. Goals and non-goals

**Goals (MVP)**
- Hands-free voice conversation: continuous listening, automatic turn detection, spoken replies.
- **Barge-in:** if the user speaks while the agent is talking, the agent stops and listens.
- Saved conversation history. Resuming a conversation restores its context.
- People with spoken aliases, so names are recognised and transcribed correctly.
- Username + PIN login, with accounts created manually by an admin.
- Low development cost and fast delivery.

**Non-goals (for now)**
- Public sign-up, email, password reset.
- Server-side monitoring of live audio, moderation or recording.
- Native mobile apps (a responsive web app only).
- Long-term semantic memory (vectors). Section 13 covers how to add it later.

---

## 2. Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Frontend | **Next.js (App Router) + TypeScript** | All voice code runs in client components |
| UI | **shadcn/ui + Tailwind CSS** | Custom voice orb and transcript view |
| Auth | **Supabase Auth** (PIN-only login) | 6-digit PIN → `pin-login` Edge Function → `signInWithPassword` |
| Database | **Supabase Postgres** | Row-level security (RLS) on every table |
| Backend | **Supabase Edge Functions** (Deno) | Short request/response jobs only (`realtime-session`, `agent-tool`, `enroll-alias`, `pin-login`) |
| Voice model | **Gemini Live API** (`GEMINI_LIVE_MODEL`, default `gemini-4-live`) | Voice `GEMINI_LIVE_VOICE` (default `Aoede`), set via env var |
| Transport | **WebSocket** (`BidiGenerateContentConstrained`) from browser to Gemini | Ephemeral token minted by `realtime-session`, browser echo cancellation, server-side interruption handling |
| Transcription | Gemini Live `inputAudioTranscription` & `outputAudioTranscription` | `customVocabulary` seeded with people names/aliases and Singlish words; `enroll-alias` transcribes spoken name clips |

---

## 3. The main constraint and how it's solved

Supabase Edge Functions are **short-lived** and can't hold a voice connection open for minutes.

**Solution: the browser holds the live WebSocket connection to the Gemini Live API directly.** The backend never handles live audio. Edge Functions only:

1. create a short-lived **ephemeral token** (`realtime-session`) with the session settings, system prompt, and tools locked on the server,
2. run task tool calls the model asks for (`agent-tool`),
3. transcribe spoken name/alias clips during People enrollment (`enroll-alias`),
4. handle PIN-only sign-in (`pin-login`).

Each of these finishes in a few seconds. The real `GEMINI_API_KEY` never leaves Supabase secrets.

---

## 4. System overview

```mermaid
flowchart LR
  subgraph Browser["Browser (Next.js client)"]
    MIC[Mic] --> WS[WebSocket<br/>BidiGenerateContentConstrained]
    WS --> SPK[Speaker]
    WS --> UI[UI: orb, transcript, tasks, people]
  end

  subgraph Supabase
    AUTH[Auth]
    EF1[fn: realtime-session]
    EF2[fn: agent-tool]
    EF3[fn: enroll-alias]
    EF4[fn: pin-login]
    DB[(Postgres + RLS)]
  end

  GEM[Gemini Live API]
  GEM_REST[Gemini API]

  Browser -- "1. get ephemeral token" --> EF1
  EF1 -- "auth_tokens" --> GEM_REST
  WS -- "2. live audio + tool calls" --> GEM
  Browser -- "3. tool calls" --> EF2
  Browser -- "4. alias audio" --> EF3
  EF3 --> GEM_REST
  EF1 & EF2 & EF4 --> DB
  Browser -- "PIN sign-in" --> EF4
  Browser --> AUTH
```

---

## 5. Authentication (PIN only)

The user types a **6-digit PIN** and nothing else. The PIN identifies the user, so every PIN is **unique**.

**How a PIN finds its user**
- Supabase Auth stores the PIN as the user's password (a salted bcrypt hash), which can't be searched.
- So `pin_logins` also stores `HMAC-SHA256(PIN_PEPPER, pin)`. That hash *can* be looked up, and its unique index guarantees no two users share a PIN. `PIN_PEPPER` is a secret known only to the Edge Function and the admin scripts.
- `pin_logins` and `pin_login_failures` have RLS on with no policies, so only the service role can read them.

**Sign-in flow** (`supabase/functions/pin-login`, called with the publishable key and no user JWT):
1. **Rate limit:** reject with 429 if there have been 10 failures from this IP, or 100 failures overall, in the last 15 minutes.
2. **Find the user:** look up `pin_logins` by the HMAC. If nothing matches, record the failure, wait about 0.6 s, and return 401.
3. **Sign in:** get the user's Auth email and call `signInWithPassword(email, pin)`, so Supabase Auth still checks its own bcrypt hash.
4. **Return the session:** send `{ access_token, refresh_token }` back. The browser calls `supabase.auth.setSession()`, and from there `@supabase/ssr` cookies and the proxy work as before.

**Email**
- Optional, set with `--email` when the user is created.
- If given, it's stored on `profiles.email` and used as the Supabase Auth email.
- If not, Auth gets a made-up `<username>@<AUTH_EMAIL_DOMAIN>` address that never receives mail. Usernames remain as account identifiers.

**Admin commands** (run in `frontend/`, using `SUPABASE_SECRET_KEY` and `PIN_PEPPER` from `.env.local`)
- `npm run create-user -- <username> ["Display Name"] [--email name@example.com]`: creates the auth user, the profile and the PIN lookup, and prints the PIN once.
- `npm run reset-pin -- <username>`: issues a new unique PIN. It's also the migration path for users created before PIN-only login.

**Dashboard settings**
- Allow new sign-ups: **off**
- Confirm email: **off**
- Minimum password length: **6**
- Auth rate limits: **keep defaults**

**Security trade-off:** every PIN handed out is a valid login, so with *N* users a random guess succeeds with probability *N* / 1,000,000. The rate limits keep that impractical: at most 10 guesses per IP per 15 minutes and 100 overall. Moving to 8-digit PINs would make guessing 100× harder.

---

## 6. Realtime session design

### 6.1 Session settings (fixed by the server in the ephemeral key)

| Setting | Value | Purpose |
|---|---|---|
| `model` | `REALTIME_MODEL` env (`gpt-realtime-2.1-mini`) | Cheap model for development |
| `instructions` | System prompt + user profile + **people roster** + **conversation summary** + **recent messages** | Restores context, recognises names |
| `voice` | `REALTIME_VOICE` env | |
| Turn detection | `semantic_vad` (fallback `server_vad`), `interrupt_response: true`, `create_response: true` | Always listening, auto-reply, barge-in |
| Input noise reduction | `near_field` | Headset/laptop mic |
| Input transcription | `TRANSCRIBE_MODEL` with `prompt` = all people names and aliases | User-side transcripts with correct name spelling |
| Tools | `add_person`, `add_alias`, `get_person_details` (optional) | See section 8 |
| Truncation | auto (API default) | Keeps long sessions inside the context window |
| Ephemeral key expiry | ~60 s | Only needed to connect |

### 6.2 Starting a session

```mermaid
sequenceDiagram
  participant U as User
  participant C as Browser
  participant F as fn realtime-session
  participant D as Postgres
  participant O as OpenAI Realtime

  U->>C: Press Start (or open a past conversation)
  C->>F: POST {conversation_id?} + user JWT
  F->>D: create or load conversation, insert sessions row
  F->>D: load profile, people+aliases, summary, last N messages
  F->>F: build instructions + transcription prompt + tools
  F->>O: POST /v1/realtime/client_secrets (server API key)
  O-->>F: ephemeral key
  F-->>C: {client_secret, conversation_id, session_id, next_position, expires_at}
  C->>C: getUserMedia (echo cancellation on), create RTCPeerConnection + data channel
  C->>O: POST /v1/realtime/calls (SDP offer, Bearer ephemeral key)
  O-->>C: SDP answer
  O-->>C: session.created (data channel)
  C->>U: state = listening
```

### 6.3 Turn-taking and barge-in

Client state machine:

```
idle → connecting → listening ⇄ user_speaking → thinking → assistant_speaking
                        ▲                                        │
                        └──────── (user speaks = barge-in) ──────┘
reconnecting ← (drop/expiry from any live state) → listening
```

| Server event | Client reaction |
|---|---|
| `input_audio_buffer.speech_started` | → `user_speaking`. If the assistant was speaking, mark that assistant item `interrupted = true` |
| `input_audio_buffer.speech_stopped` | → `thinking` |
| `response.created` / `output_audio_buffer.started` | → `assistant_speaking` |
| `output_audio_buffer.stopped` / `response.done` | → `listening`. Collect `usage` from `response.done`. `status: cancelled` means it was interrupted |
| `conversation.item.added` | Record the item order (gives each message its `position`) |
| `conversation.item.input_audio_transcription.completed` | User transcript → TranscriptSync |
| `response.output_audio_transcript.done` | Assistant transcript → TranscriptSync |
| `response.function_call_arguments.done` | Tool router (section 8) |
| `error` | Log it, show a toast. Reconnect if the error is fatal |

With WebRTC, OpenAI cancels the reply and cuts it at the audio the user actually heard. The client doesn't need to send `conversation.item.truncate` itself. That would only be needed if the transport were WebSocket.

### 6.4 Keeping it always on (reconnects)

Sessions have a **maximum duration** (check the docs for the chosen model), and networks drop. `SessionManager` makes reconnects invisible to the user:

- It watches `pc.connectionState`, data-channel `close`, fatal `error` events, and a timer set a few minutes before the session limit.
- When the limit is near, it waits until the state is `listening` (never mid-reply), then calls `realtime-session` again with the **same `conversation_id`**, connects a new peer, and closes the old one.
- After a drop, it retries with exponential backoff (1 s, 2 s, 4 s … max 30 s) and shows a "Reconnecting…" badge.
- **Idle timeout:** after `IDLE_TIMEOUT` of no speech (e.g. 3 min), it disconnects to save money. The UI shows "Tap to resume", which reconnects with the same conversation.
- Each reconnect creates a new `sessions` row. The context comes back from the summary plus recent messages.

---

## 7. Saving conversation context

**Within a session:** the OpenAI session itself keeps the full conversation. Nothing is resent.

**Across sessions (saved in the database):**

1. **TranscriptSync** buffers finished turns and inserts them directly into `messages` through supabase-js (RLS enforces ownership). It writes per turn, or every 2–3 s.
2. Each row carries `openai_item_id` (unique), so retries can't create duplicates.
3. **Ordering:** user transcripts often arrive *after* the assistant has started replying, so insert order is unreliable. The client gives each item a `position` in `conversation.item.added` order, starting at the `next_position` returned by `realtime-session`.
4. On hang-up or tab close, the client calls `end-session` using `fetch(..., { keepalive: true })` (unlike `sendBeacon`, this allows the auth header). It sends the session's accumulated usage.
5. `end-session` runs `summarize-conversation` in the background when the number of messages not yet summarized exceeds a threshold (e.g. 10).
6. **On the next session start,** `realtime-session` puts the following into `instructions`:
   - `conversations.summary` (covers messages up to `summary_upto_position`),
   - the last *N* messages after that (e.g. 20, limited by characters).

   History goes into `instructions` rather than being added as assistant text items, which can push the model toward text-style replies.

**Known gap:** if the tab is killed mid-turn, that last turn can be lost. That's acceptable for the MVP. An optional pg_cron job can close stale sessions and summarize their conversations.

---

## 8. People and aliases

### 8.1 Concept
Users register the people they talk about. Each person has a display name ("Mother"), a relationship, optional notes, and **aliases**: the words the user actually says ("Amma", "Ammi", "Mum").

### 8.2 Enrolling aliases by voice

```mermaid
sequenceDiagram
  participant U as User
  participant C as Settings > People
  participant F as fn enroll-alias
  participant O as OpenAI transcription
  participant D as Postgres

  U->>C: Record name 2–3 times (MediaRecorder, ≤3 s each)
  C->>F: multipart clips + person display name + JWT
  F->>O: transcribe each clip
  O-->>F: texts
  F-->>C: unique candidate spellings ["Amma","Ama","Umma"]
  U->>C: keep / remove / type extra aliases
  C->>D: insert person_aliases (source = voice / typed)
```

The user **says** the name; they don't spell it. Transcribing their own voice shows how speech recognition hears *this user's* pronunciation. Only text is stored. Audio clips are thrown away in the MVP.

### 8.3 How the model uses them
- **Session instructions:** a short roster, e.g. *"People the user knows: Mother (relationship: mother; also called Amma, Ammi, Mum)…"*. The speech-to-speech model recognises these words straight from the audio.
- **Transcription prompt:** a plain list of all names and aliases, so saved transcripts spell them correctly.
- **No vectors for this.** The list is small and fits in the prompt. If fuzzy name lookup is ever needed, use `pg_trgm` / `fuzzystrmatch` (sound-alike matching), not text embeddings.

### 8.4 Model tools

| Tool | Arguments | Effect |
|---|---|---|
| `add_person` | `display_name`, `relationship?`, `aliases?[]`, `notes?` | Creates a person (and aliases) |
| `add_alias` | `person_name`, `alias` | Adds an alias to an existing person |
| `get_person_details` *(optional)* | `name` | Returns notes for a person. Only needed once notes get long |

Tool call flow: `response.function_call_arguments.done` → client tool router → `tool-call` Edge Function (with JWT) → result → client sends `conversation.item.create` (`function_call_output`) and then `response.create`.

Edits made in Settings **during** a live session apply on the next session (MVP). Later, the client can fetch a refreshed roster and send `session.update`.

---

## 9. Database schema

All tables live in `public`, have RLS enabled, and are scoped by `user_id = auth.uid()`. Timestamps are `timestamptz default now()`. IDs are `uuid default gen_random_uuid()`.

### `profiles`
| Column | Type | Notes |
|---|---|---|
| `user_id` | uuid PK → `auth.users(id)` on delete cascade | |
| `username` | text, unique, lowercase check | Login identifier |
| `display_name` | text | Used in the prompt ("The user's name is …") |
| `preferences` | jsonb default `{}` | voice, language, etc. (later) |
| `created_at` | timestamptz | |

RLS: select/update own row. Inserts are done only by the admin script (service role).

### `conversations`
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid → `auth.users` | |
| `title` | text null | Auto-generated by the summarizer |
| `summary` | text null | Rolling summary |
| `summary_upto_position` | int default 0 | Last message covered by the summary |
| `status` | text check in (`active`,`archived`) | |
| `created_at`, `last_active_at` | timestamptz | |

Index: `(user_id, last_active_at desc)`.

### `sessions`
One row per WebRTC connection. A conversation has many.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `conversation_id` | uuid → `conversations` on delete cascade | |
| `user_id` | uuid | |
| `model`, `voice` | text | Snapshot of the settings used |
| `openai_session_id` | text null | From `session.created` |
| `started_at`, `ended_at` | timestamptz | |
| `end_reason` | text check in (`user`,`expired`,`network`,`idle`,`error`) | |
| `input_text_tokens`, `input_audio_tokens`, `output_text_tokens`, `output_audio_tokens` | int default 0 | Reported by the client from `response.done` |

Index: `(conversation_id, started_at)`.

### `messages`
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `conversation_id` | uuid → `conversations` on delete cascade | |
| `session_id` | uuid → `sessions` | |
| `user_id` | uuid | |
| `position` | int | Order within the conversation |
| `role` | text check in (`user`,`assistant`,`tool`) | |
| `content` | text | Transcript |
| `openai_item_id` | text unique | Idempotent upsert key |
| `interrupted` | bool default false | Assistant reply was cut off |
| `created_at` | timestamptz | |

Index: `(conversation_id, position)`.

### `people`
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid | |
| `display_name` | text | "Mother" |
| `relationship` | text null | |
| `notes` | text null | |
| `created_at` | timestamptz | |

Unique: `(user_id, lower(display_name))`.

### `person_aliases`
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `person_id` | uuid → `people` on delete cascade | |
| `user_id` | uuid | |
| `alias` | text | "Amma" |
| `source` | text check in (`typed`,`voice`,`conversation`) | `conversation` = added by a tool |
| `created_at` | timestamptz | |

Unique: `(person_id, lower(alias))`.

**RLS pattern (every table except `profiles`):** `select / insert / update / delete` using and with check `user_id = (select auth.uid())`. Edge Functions use the **caller's JWT** (not the service role) wherever possible, so RLS still applies.

---

## 10. Edge Functions

All functions require a valid Supabase JWT (`verify_jwt = true`) and share helpers in `_shared/`.

| Function | Called by | Input | Does | Output |
|---|---|---|---|---|
| **`realtime-session`** | Client: start, resume, reconnect | `{ conversation_id? }` | Create/load the conversation, insert a `sessions` row, load profile + people + summary + recent messages, build instructions/tools/transcription prompt, call OpenAI `client_secrets` | `{ client_secret, expires_at, conversation_id, session_id, next_position, model }` |
| **`end-session`** | Client: hang-up, tab close (`keepalive`), idle, expiry | `{ session_id, end_reason, usage }` | Close the session row, update `last_active_at`, start the summarizer in the background if needed | `{ ok }` |
| **`summarize-conversation`** | `end-session` (background), optional pg_cron | `{ conversation_id }` | Previous summary + new messages → cheap text model → update `summary`, `summary_upto_position`, `title` | `{ ok }` |
| **`tool-call`** | Client tool router | `{ name, arguments, conversation_id }` | Check the tool name is allowed, run it (insert people/aliases, look up details) | `{ output }` (JSON string for the model) |
| **`enroll-alias`** | Settings → People | multipart: 1–3 audio clips (≤3 s, webm/mp4) | Transcribe each clip, clean up and de-duplicate | `{ candidates: string[] }` |

`_shared/` contents: `cors.ts`, `supabase.ts` (client built from the caller's JWT), `openai.ts` (fetch wrappers), `prompt.ts` (builds instructions and roster), `tools.ts` (tool schemas and handlers, shared by `realtime-session` and `tool-call`), `env.ts`.

> **Alternative (not chosen):** these could all be Next.js Route Handlers instead, giving one deploy target. The design is the same either way. Supabase Edge Functions are used to keep the backend next to the database.

---

## 11. Frontend

### 11.1 Routes
| Route | Purpose |
|---|---|
| `/login` | Username + 6-digit PIN (`Input`, `InputOTP`, `Button`) |
| `/` | Live voice screen: orb, status badge, live transcript, start/stop, mute |
| `/c/[id]` | Past conversation: transcript (read-only) + "Continue by voice" |
| `/settings/people` | List, add, edit and delete people. Alias chips, voice enrollment |

The `(app)` layout has a sidebar (conversation list) and an auth gate enforced by middleware.

### 11.2 Client modules (`lib/realtime/`)
| Module | Responsibility |
|---|---|
| `RealtimeClient.ts` | Gets the mic (`echoCancellation`, `noiseSuppression`, `autoGainControl`), creates the peer connection and data channel, does the SDP exchange, sends events typed by `events.ts`, cleans up |
| `SessionManager.ts` | Calls `realtime-session`, schedules the reconnect before expiry, retries with backoff, idle timeout, calls `end-session` |
| `agentState.ts` | Turns server events into the UI state machine (section 6.3) |
| `TranscriptSync.ts` | Item order → `position`, buffers and upserts `messages`, marks interruptions |
| `tools.ts` | Sends function calls to `tool-call`, returns output to the model |
| `usage.ts` | Adds up `response.done` usage per session |
| `events.ts` | TypeScript types for the client and server events used |

`hooks/useVoiceAgent.ts` exposes `{ state, transcript, start, stop, mute, conversationId, error }` to the components.

### 11.3 UI components
- **shadcn/ui:** `Button`, `Card`, `Input`, `InputOTP`, `Form`, `Dialog`/`Sheet`, `Select`, `Badge`, `ScrollArea`, `Sidebar`, `Skeleton`, `Tooltip`, `AlertDialog`, `Sonner`, `Progress`.
- **AI Elements:** `Conversation` / `Message` for the transcript.
- **Custom:** `VoiceOrb` (Web Audio `AnalyserNode` on the mic and remote streams → CSS/canvas animation), `StatusBadge`, `AliasRecorder` (MediaRecorder, 3 takes), `AliasChips`.

---

## 12. File structure

```
voice-agent/
├─ app/
│  ├─ (auth)/login/page.tsx
│  ├─ (app)/layout.tsx
│  ├─ (app)/page.tsx                      # live voice screen
│  ├─ (app)/c/[id]/page.tsx               # past conversation
│  ├─ (app)/settings/people/page.tsx
│  ├─ layout.tsx
│  └─ globals.css
├─ components/
│  ├─ ui/                                 # shadcn (generated)
│  ├─ ai-elements/                        # AI Elements (generated)
│  ├─ voice/        VoiceOrb.tsx, StatusBadge.tsx, Transcript.tsx, VoiceControls.tsx
│  ├─ people/       PersonList.tsx, PersonDialog.tsx, AliasRecorder.tsx, AliasChips.tsx
│  └─ layout/       AppSidebar.tsx
├─ hooks/
│  └─ useVoiceAgent.ts
├─ lib/
│  ├─ supabase/     client.ts, server.ts, middleware.ts
│  ├─ auth/         usernameToEmail.ts
│  ├─ realtime/     RealtimeClient.ts, SessionManager.ts, agentState.ts,
│  │                TranscriptSync.ts, tools.ts, usage.ts, events.ts
│  └─ db/           types.ts                # generated by `supabase gen types`
├─ middleware.ts                          # session refresh + route protection
├─ scripts/
│  └─ create-user.ts                      # admin: create auth user + profile
├─ supabase/
│  ├─ config.toml
│  ├─ migrations/
│  │  ├─ 0001_profiles.sql
│  │  ├─ 0002_conversations_sessions_messages.sql
│  │  └─ 0003_people_aliases.sql
│  └─ functions/
│     ├─ _shared/   cors.ts, supabase.ts, openai.ts, prompt.ts, tools.ts, env.ts
│     ├─ realtime-session/index.ts
│     ├─ end-session/index.ts
│     ├─ summarize-conversation/index.ts
│     ├─ tool-call/index.ts
│     └─ enroll-alias/index.ts
├─ docs/
│  └─ ARCHITECTURE.md
├─ components.json
├─ next.config.ts
├─ package.json
└─ .env.local.example
```

---

## 13. Configuration and secrets

**Next.js (`.env.local`)**, safe for the browser:
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` (publishable key)
- `NEXT_PUBLIC_AUTH_EMAIL_DOMAIN` (e.g. `voice-agent.local`)
- `NEXT_PUBLIC_IDLE_TIMEOUT_SEC` (e.g. `180`)

**Supabase secrets** (`supabase secrets set`), server-only:
- `OPENAI_API_KEY`
- `REALTIME_MODEL` = `gpt-realtime-2.1-mini`
- `REALTIME_VOICE`
- `TRANSCRIBE_MODEL`
- `SUMMARY_MODEL`
- `HISTORY_MESSAGES` (e.g. `20`), `SUMMARY_THRESHOLD` (e.g. `10`)

**Local only:** `SUPABASE_SERVICE_ROLE_KEY`, for `scripts/create-user.ts`. Never commit it and never ship it to the browser.

---

## 14. Cost controls (development)
- Use the mini Realtime model and cheap transcription and summary models, all chosen through env vars.
- The idle timeout disconnects after a period of silence. There's also a mute button and a clear stop button.
- Keep the instructions short: summary plus a capped number of recent messages, plus a compact roster.
- Record token usage per session (`sessions.*_tokens`) to spot expensive patterns early.
- Optional: a per-user daily session or minute cap, checked in `realtime-session`.

---

## 15. Security notes
- The OpenAI API key exists only in Edge Function secrets. The browser gets ephemeral keys that expire in about 60 seconds.
- The instructions, tools and model are fixed when the server creates the key. The client can't escalate.
- RLS on every table. Edge Functions act as the calling user, not as the service role.
- `tool-call` only runs tools on an allow-list and validates their arguments.
- `enroll-alias` limits clip count, size and duration.
- Sign-ups are disabled, and auth rate limits stay on.

---

## 16. Known limitations
- Sessions have a maximum length, so long conversations reconnect (designed to be seamless, but a short gap is possible).
- The last half-finished turn may be lost if the tab is killed.
- Token usage is reported by the client (fine for an MVP, not suitable for billing).
- An interrupted assistant transcript may contain words the user never heard.
- Mobile Safari: test MediaRecorder output format (mp4) and autoplay/audio unlock early.

---

## 17. Future extensions
- **Server-side session monitoring:** OpenAI allows a server WebSocket to join the same session, for server-side tools, guaranteed transcript saving and moderation. It needs a long-running host (Fly.io, Railway, Cloudflare Durable Objects), not Edge Functions.
- **Long-term memory:** a `memories` table with a pgvector `embedding`, plus a `recall_memory` tool.
- **Live roster refresh:** `session.update` after edits in Settings.
- **Real accounts:** attach real emails to existing users, enable magic links.
- **Audio archive:** a Storage bucket for recordings (with consent).

---

## 18. Build order
1. **Setup:** Next.js + Tailwind + shadcn, Supabase project, `@supabase/ssr`, middleware.
2. **Auth:** `0001_profiles.sql`, `create-user.ts`, login page.
3. **First voice round trip:** a basic `realtime-session` (no history) plus `RealtimeClient`. Talk to the model and confirm barge-in works.
4. **State and UI:** state machine, `VoiceOrb`, status badge, live transcript.
5. **Saving history:** migration 0002, `TranscriptSync`, `end-session`, sessions and usage.
6. **Context restore:** load the summary and recent messages in `realtime-session`, `summarize-conversation`, conversation list and `/c/[id]`.
7. **Reconnects:** `SessionManager` expiry, backoff, idle timeout.
8. **People:** migration 0003, Settings page, `enroll-alias`, roster in the prompt and transcription prompt.
9. **Tools:** `add_person`, `add_alias` via `tool-call`.
10. **Polish:** error toasts, mobile testing, cost review.
