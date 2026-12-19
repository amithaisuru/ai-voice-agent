# Voice Agent API: client integration guide

For developers (and coding agents) building a client, such as an iOS or Android app, on the Voice Agent backend.

> **Breaking change (December 2026): the voice provider moved from OpenAI Realtime to Google Gemini Live.**
> `realtime-session` keeps its request and response fields, but `client_secret` is now a single-use Gemini ephemeral token (`auth_tokens/...`) for a **WebSocket** to `websocket_url`, not an OpenAI key for WebRTC. Clients built against OpenAI (`/v1/realtime/calls`, the `oai-events` data channel, `function_call_output`) must move to the Gemini Live flow in §3 and §4. New: `provider` and `websocket_url` in the response, and an optional `resume_handle` in the request.

| File | What it is |
|---|---|
| [`postman/specs/voice-agent-edge-functions.yaml`](../../postman/specs/voice-agent-edge-functions.yaml) | **The contract.** OpenAPI 3.1: every Edge Function, request/response schema, error and example. |
| `postman/collections/Voice Agent Edge Functions/` | Postman collection generated from the spec, ready to call. |
| This guide | The flows that span several calls (sign-in, live voice, tool calls, people) and the tables you access directly. |

If this guide and the spec ever disagree, the spec wins. If the spec and the code disagree, the code wins and the docs have a bug. `node scripts/api-docs.mjs check` detects drift.

---

## 1. Basics

- **Base URL:** `https://<projectRef>.supabase.co`. Edge Functions are at `/functions/v1/<name>`, and the Data API (tables) at `/rest/v1/<table>`.
- **Keys:**
  - The **publishable key** (`sb_publishable_...`) is safe to ship in an app. Send it as `apikey` on every request.
  - The user's **access token** (from `pin-login`) goes in `Authorization: Bearer <token>` on everything except `pin-login`.
  - Never put the secret key in an app.
- **Use a Supabase SDK** (supabase-swift, supabase-kt, supabase_flutter, supabase-js). It sends both headers, refreshes the session and signs Data API calls. Raw HTTP works too; the spec has everything needed.
- **Errors:** `{ "error": "<message safe to show>" }` with a 4xx/5xx status. The one exception is `agent-tool` (see §4). The spec gives a handling hint for every status code.

| Function | Auth | Purpose |
|---|---|---|
| `pin-login` | publishable key only | Exchange a 6-digit PIN for a session |
| `realtime-session` | user | Single-use token to open a live voice connection to Gemini |
| `agent-tool` | user | Run a task tool the voice model asked for |
| `enroll-alias` | user | Turn recordings of a name into spellings (People screen) |

---

## 2. Sign-in (`pin-login`)

1. The user enters a 6-digit PIN. Keep it as a **string**, so leading zeros survive.
2. `POST /functions/v1/pin-login` with `{"pin":"042817"}` and only the `apikey` header.
3. On `200`, call `auth.setSession(access_token, refresh_token)`. From then on the SDK keeps the session fresh.
4. On `401` (wrong PIN), clear the field. On `429`, stop for 15 minutes; there's no `Retry-After` header. On `503`, retry with backoff.
5. **Sign out:** `auth.signOut()`, and close any live voice connection first.

PINs are unique per user and created by an admin (`npm run create-user`, `npm run reset-pin`). There's no self sign-up.

---

## 3. Live voice session (`realtime-session` + Gemini Live WebSocket)

The app holds a **WebSocket directly to the Gemini Live API**. The backend only issues a short-lived, single-use token; audio never passes through Supabase.

```
App ──POST realtime-session──► Supabase   → { client_secret, expires_at (≈120 s to connect), model, provider, websocket_url }
App ──WSS <websocket_url>?access_token=<client_secret>──► Gemini
App ──{"setup":{"model":"models/<model>"}}──► Gemini      (the real setup is locked in the token)
App ◄── {"setupComplete":{}} ─────────────── Gemini
App ⇄ realtimeInput audio up (16 kHz PCM) / serverContent audio + transcripts down (24 kHz PCM), toolCall / toolResponse ⇄ Gemini
```

### Connect
1. **Ask for the mic** with echo cancellation, noise suppression and auto gain on.
   - iOS: use the `.playAndRecord` audio session category with `.voiceChat` mode. Without echo cancellation, the model hears itself and interrupts its own replies.
2. **Get a token:** `POST /functions/v1/realtime-session` with `{"timezone": "<device IANA zone>"}`. Send `resume_handle` and `history` too when reconnecting (see "Resuming").
3. **Open the WebSocket** to `websocket_url + "?access_token=" + encodeURIComponent(client_secret)` before `expires_at`. The token works for one connection only.
4. **Send the setup message** first: `{"setup":{"model":"models/<model>"}}`, then wait for `{"setupComplete":{}}`.
5. **Stream the mic** as raw 16-bit little-endian PCM, mono, 16 kHz, in chunks of about 20–100 ms:
   `{"realtimeInput":{"audio":{"mimeType":"audio/pcm;rate=16000","data":"<base64>"}}}`.
   When the mic is muted or paused for more than a second, send `{"realtimeInput":{"audioStreamEnd":true}}`.
6. **Play the model's audio:** each `serverContent.modelTurn.parts[].inlineData.data` is base64 16-bit little-endian PCM, mono, **24 kHz**. Queue the chunks and play them in order.

**Don't change the setup.** The model, voice, instructions, turn detection, transcription and tools are fixed by the server inside the token, and the app can't change them.

### What the server already configured
- **Always listening:** automatic activity detection with low end-of-speech sensitivity, so long pauses don't end the user's turn. The app doesn't need push-to-talk.
- **Barge-in:** when the user starts talking, Gemini stops the reply and sends `serverContent.interrupted: true`. Over WebSocket the app must **stop playback at once and drop all queued audio**; the server can't cut audio the app already buffered.
- **Transcripts:** both sides are transcribed for display, biased toward the names on the People screen and common Singlish words.
- **Long sessions:** session resumption and context window compression are on.

### Server messages to handle
| Message | Use |
|---|---|
| `setupComplete` | Connected. Start streaming the mic |
| `serverContent.modelTurn.parts[].inlineData` | Assistant audio chunk. Play it |
| `serverContent.inputTranscription.text` | User transcript, in pieces. Append to the current user turn |
| `serverContent.outputTranscription.text` | Assistant transcript, in pieces. Append to the current assistant turn |
| `serverContent.interrupted` | The user barged in. Stop and flush playback; the assistant turn ends here |
| `serverContent.turnComplete` | The model's turn is over. Back to listening |
| `toolCall.functionCalls[]` | **Run the tool calls (§4)** |
| `toolCallCancellation.ids` | The user interrupted. Don't run these calls or send their results |
| `sessionResumptionUpdate` | When `resumable` is true, store `newHandle` for the next reconnect |
| `goAway.timeLeft` | This connection closes soon. Reconnect now |

### Keeping it alive
- **Connection limit:** Gemini closes each WebSocket after about **10 minutes** and sends `goAway` first. Reconnect then, preferably while nobody is speaking: get a new token with `resume_handle` (steps 2–4), and close the old socket once the new one has `setupComplete`.
- **Dropped connection:** if the WebSocket closes unexpectedly or errors, reconnect with `resume_handle` and exponential backoff (1 s, 2 s, 4 s … max 30 s). After about 8 failures, show an error.
- **Ending a session** (Stop, app goes to background, sign-out): close the WebSocket and release the mic.

### Resuming
Send both on every reconnect:
`{"resume_handle":"<latest newHandle>","history":[{"role":"user","text":"…"},{"role":"assistant","text":"…"}], "timezone":"…"}`.
- **`resume_handle`** continues the same Gemini session with its full memory. Handles stay valid for about 2 hours after the connection ends.
- **`history`** is the fallback if the handle is missing or no longer valid. Only finished, non-empty turns, oldest first. The server keeps the newest 30 turns and at most 8,000 characters, and tells the model not to greet the user again.

The transcript lives on the device; it isn't stored on the server.

---

## 4. Tool calls (`agent-tool`)

The model manages tasks by calling four tools: `add_tasks`, `list_tasks`, `update_tasks` and `delete_tasks`. The app passes each call along:

1. On a `toolCall` message, take `toolCall.functionCalls` in order. Skip any call whose `id` arrives in a `toolCallCancellation`; the user interrupted, and those calls must not run.
2. For each call, **in order and one at a time**, `POST /functions/v1/agent-tool` with
   `{"name": call.name, "arguments": call.args}`. Pass `args` through unchanged.
3. Send the results back in one message, after all calls ran:
   ```json
   {"toolResponse":{"functionResponses":[{"id":"<call.id>","name":"<call.name>","response":<response.output>}]}}
   ```
4. Nothing else to send. The tools are blocking: the model waits for the results, then speaks the confirmation.

**Response fields** (`{ output, tasks?, deleted_ids? }`):
- **`output`** goes back to the model and nowhere else. Problems arrive as **HTTP 200** with `output.error` (bad date, unknown id, limits), so pass them to the model like any other result and it will explain them.
- **`tasks`** (full rows) and **`deleted_ids`** are for your UI, e.g. a "tasks added in this conversation" panel. Never send them to the model.
- **Network or HTTP failure:** send `{"error":"The task service is unavailable right now."}` as the `response`, so the model doesn't wait forever.
- **Duplicates:** `add_tasks` doesn't save a task that looks like an existing open one. It returns it in `possible_duplicates`, and the model asks the user. Nothing for the app to do.

Argument and output schemas: `AddTasksArgs`, `ListTasksArgs`, `UpdateTasksArgs`, `DeleteTasksArgs` and the `*Output` schemas in the spec.

---

## 5. People and pronunciations (`enroll-alias` + tables)

1. **Create the person** in table `people`: `display_name`, `relationship_type` (`personal` or `professional`) and `relationship` (e.g. "Mother", "Director").
2. **Record the name** 3 times (at most 3 s each) and `POST /functions/v1/enroll-alias` as `multipart/form-data`:
   - `name`: the typed name.
   - `clip`: repeat the field once per recording, each ≤ 1 MB.
   - Send the real content type. iOS AAC (m4a) is `audio/mp4`; also accepted are `audio/webm`, `audio/mpeg`, `audio/ogg` and `audio/wav`.
3. **Show `candidates`**, let the user keep or edit them, and insert the kept ones into `person_aliases` with `source: "voice"` (or `"typed"`).

These names and pronunciations are added to the voice model's prompt from the **next** session.

---

## 6. Tables you access directly (Data API)

Row-level security limits every row to its owner (`user_id = auth.uid()`). `user_id` fills itself in, so never send it.

| Table | App can | Columns (writable) | Limits |
|---|---|---|---|
| `profiles` | read own row | `username`, `display_name`, `email` (all read-only) | — |
| `people` | select, insert, update, delete | `display_name`, `relationship_type` (`personal`\|`professional`), `relationship` | 5 per user; name unique per user, ignoring case |
| `person_aliases` | select, insert, update, delete | `person_id`, `alias`, `source` (`voice`\|`typed`) | 10 per person; unique per person, ignoring case |
| `tasks` | select (insert/update/delete allowed, but prefer voice) | see the `Task` schema in the spec | 200 open per user |

- **Tasks:** always filter `deleted_at=is.null`. Deleted tasks are soft-deleted.
  - Personal/work board: `select=*,person:people(display_name)&deleted_at=is.null&order=due_date.asc.nullslast`.
  - People with aliases: `select=id,display_name,relationship_type,relationship,person_aliases(id,alias,source)`.
- **Limit errors** come back as Postgres error `23514` with messages like "You can add up to 5 people." Duplicates are `23505`.
- **Deleting a person** also deletes their aliases. Their tasks stay, with the link removed.

---

## 7. Limits at a glance

| What | Limit |
|---|---|
| PIN sign-in failures | 10 per IP and 100 overall per 15 min |
| `realtime-session` token | Single use, ~120 s to connect |
| Voice connection length | ~10 min per WebSocket (Gemini); reconnect with `resume_handle` |
| Resume handle | Valid ~2 h after the connection ends |
| Resume history | 30 turns / 8,000 characters |
| `agent-tool` items per call | 15 |
| `list_tasks` results | 25, plus a `more` count |
| `enroll-alias` | 1–5 clips, ≤ 1 MB each |
| People / aliases / open tasks | 5 per user / 10 per person / 200 per user |

---

## 8. Keeping this documentation current

These docs are part of the code. Any change to `supabase/functions/**` must update the spec and this guide in the same change, then run:

```bash
node scripts/api-docs.mjs build   # lints the spec, regenerates the Postman collection, records source hashes
node scripts/api-docs.mjs check   # fails if code changed after the docs were last built
```

The full rules for agents and developers are in [`AGENTS.md`](../../AGENTS.md).
