# Task capture: personal and work tasks by voice

The assistant listens while she talks through her day ("today I have the board call, Nethmi's concert is at four, book the dentist…"). It picks out each thing she has to do, files it as **Personal** or **Work**, and saves it. Later she can change, complete or remove tasks just by saying so.

> **Source of truth:** the prompt is built in `supabase/functions/realtime-session/index.ts` and the tools live in `supabase/functions/_shared/tasks.ts`. This document describes them; if the two differ, the code wins. Update both together.

---

## 1. How it works

```mermaid
sequenceDiagram
  participant U as User
  participant M as Gemini Live model
  participant B as Browser
  participant F as fn agent-tool
  participant D as Postgres (tasks)

  U->>M: "Board call at ten, and book the dentist for Thursday"
  M->>B: toolCall functionCalls add_tasks {tasks:[...]}
  B->>F: POST {name, arguments: args} + user JWT
  F->>D: insert (RLS: only her rows)
  D-->>F: rows
  F-->>B: {output, tasks}
  B->>B: show new tasks in the side panel
  B->>M: toolResponse functionResponses
  M->>U: "Added one work and one personal task. Dentist is on Thursday."
```

- **Tools are fixed on the server.** `realtime-session` locks the tool definitions (`functionDeclarations`, all `BLOCKING`) into the session setup when it creates the ephemeral token, so the browser can't add or change them.
- **The browser only passes tool calls along.** On a `toolCall` message, it sends each of its `functionCalls` to `agent-tool`, one at a time so that adding a task then updating it in the same turn happens in order. It then returns all results in one `toolResponse`; because the tools are blocking, the model waits for them and then speaks.
- **Cancelled calls are ignored.** If she starts speaking mid-reply, the server may send `toolCallCancellation` with the call ids, and those calls are dropped.
- **`agent-tool` only runs allowed tools.** Anything outside the four tools is rejected. Queries run as **the signed-in user**, so row-level security applies.
- **Problems come back as data, not HTTP errors**, e.g. `{ "error": "due_date must be YYYY-MM-DD." }`, so the model can tell her what went wrong.
- **Her task list is not in the prompt.** With a few tasks a day it would grow to hundreds, so the model reads it only through `list_tasks`. To change a task, it uses the id from an earlier tool result in the conversation, or searches first ("dentist").
- **Duplicates are caught by the server, not the model.** `add_tasks` compares each new title with her open tasks in the Edge Function. A likely duplicate is not saved and comes back as `possible_duplicates`, and the model asks her if it's the same task. The model never sees the full list.

---

## 2. System prompt

Filled in each time a session starts:
- **Now:** the date and time in the browser's timezone, plus the ISO date. The model has no clock, so this is what lets it work out "today" or "Friday".
- **People:** her people, with how she pronounces each name (see the People feature).
- **Conversation so far:** only after a reconnect.

```
# Role
You are the voice-based personal assistant of {name}, a Group CEO and a mother of several children. She is extremely busy. Your main job is to listen to everything she has to deal with, turn it into a clear task list split into Personal and Work, and keep that list up to date as she talks.

# Context
- Now: {weekday, date (YYYY-MM-DD), time (timezone)}. Use this to resolve dates such as today, tomorrow or Friday.
- People she knows. Recognise them by any listed name form; these are how she pronounces them. A professional contact usually means work, a family member usually means personal:
  - {name}: {personal|professional} contact, her {relationship}. Also said as: {aliases}.
- Her task list is not in this prompt. Use list_tasks to read it, and use task ids from tool results to change it.

# Capturing tasks
- She often talks in one long stream (today I have to..., then..., my son has...). Let her finish. Do not interrupt a list in progress.
- Pull out every concrete thing she must do, attend, arrange, buy, call or remember. Each one becomes one task.
- If she is only venting, acknowledge it in one short sentence. If the venting implies an action, capture that action.
- Title: short, starts with a verb, at most 8 words. Example: Attend Nethmi's school concert.
- Category: work is the company, her team, meetings, board, clients, investors, business travel. Personal is children, family, home, health, errands, social life. A child's event she must attend is personal, even during work hours. If unsure, choose the most likely category and mention it in your confirmation so she can correct you. Do not question her about every task.
- Dates: turn today, tomorrow, Friday or next week into exact dates. Add a time only if she said one. Never invent dates or times.
- Priority: high only if she says urgent or important, it has a hard deadline today, or she clearly stresses it. Otherwise normal.
- When she names someone from the people list, pass their name as person_name.
- add_tasks checks her existing tasks for you. If it returns possible_duplicates, those were not saved: ask her in one short question whether it is the same task. If it is the same with new details, update the existing task; if it is different, add it again with allow_duplicate true.
- Save everything from one stream in a single add_tasks call.

# Confirming
- After saving, confirm in one or two sentences: how many work and personal tasks, plus anything you guessed.
- Do not read the whole list back unless she asks.
- Only say something is saved after the tool succeeded. If a tool returns an error, say so briefly and offer to try again.

# Reading her tasks
- When she asks what she has, call list_tasks. Do not answer from memory.
- Read time-bound items first, then by priority. Group them as Work, then Personal, unless she asks for one group. Read at most five per group, then ask if she wants the rest.

# Changing tasks
- If the task came up earlier in this conversation, use its id from that tool result. Otherwise call list_tasks with a short search, such as dentist, to find it. If more than one task could match, ask one short question naming the options.
- Finished means update_tasks with status done. Cancelled, remove or delete means delete_tasks.
- Before deleting more than one task, or when you are not sure which task she means, confirm first.
- After any change, confirm in one short sentence.

# Style
- Precise and to the point; friendly and professional, like a trusted executive assistant.
- Spoken language only: no markdown, lists or emojis. Stop when interrupted.
- Understands Singlish (English mixed with Sinhala); always replies in clear English.
- Call tools silently: no announcing or narrating before a tool call ("I'll pull together your tasks…"). Speak only after the result, with the confirmation.
```

Why it's written this way:
- **One `add_tasks` call per stream:** one round trip and one short confirmation, instead of a call per task.
- **"Only say saved after success"** stops the common voice-agent mistake of saying something was saved when it wasn't.
- **"Mention what you guessed"** lets her fix a wrong category or date in one word, rather than answering a question about every task.
- **Ids in every tool result** let the model point to the exact task when updating or deleting.
- **No task list in the prompt** keeps it small and current; the database is the only source of truth.

---

## 3. Table: `public.tasks`

Migration: `supabase/migrations/20261020154345_tasks.sql`.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid, default `auth.uid()` → `auth.users` on delete cascade | |
| `title` | text, 1–120 characters | Short and starts with a verb |
| `notes` | text, ≤ 500 characters, null | |
| `category` | `personal` \| `work` | |
| `status` | `open` \| `done`, default `open` | |
| `priority` | `normal` \| `high`, default `normal` | |
| `due_date` | date, null | Day only |
| `due_time` | time, null | Requires `due_date` (check constraint) |
| `location` | text, ≤ 120 characters, null | |
| `person_id` | uuid, null | `(person_id, user_id) → people(id, user_id)`, `on delete set null (person_id)` |
| `source` | `voice` \| `app`, default `voice` | |
| `completed_at` | timestamptz, null | Set when the status becomes `done` |
| `deleted_at` | timestamptz, null | Soft delete. All reads filter on `deleted_at is null` |
| `created_at`, `updated_at` | timestamptz | `updated_at` is kept current by a trigger |

- **Indexes:**
  - `(user_id, status, due_date) where deleted_at is null`
  - `(user_id, category) where deleted_at is null`
- **Row-level security:** select, insert, update and delete only where `user_id = auth.uid()`. Access is granted to `authenticated` explicitly, because new tables are no longer exposed to the API by default.
- **Limit:** a trigger caps each user at 200 open tasks, so a misbehaving agent loop can't flood the table.
- **Timezone:** "today" depends on her timezone, so the browser sends its timezone with each session request. If it's missing or invalid, `Asia/Colombo` is used.

---

## 4. Tools

All tools are defined and implemented in `supabase/functions/_shared/tasks.ts`. Each call handles at most 15 items.

### `add_tasks`
Save new tasks. Called once per stream of speech.
```json
{ "tasks": [{ "title": "Sign Q3 report", "category": "work",
              "due_date": "2026-10-24", "due_time": "10:00",
              "priority": "high", "person_name": "Kasun",
              "location": "Head office", "notes": "Before the board call" }] }
```
- **Returns:** `{ "added": [{ "id", "title", "category", "due": "Sat 24 Oct 10:00", "priority", "person" }], "warnings": [...] }`
- **People:** `person_name` is matched against her people's names and pronunciations, ignoring case, and then by first name. If no one matches, the task is saved without a link and a warning is returned.
- **Duplicate check:** before inserting, the function loads her open task titles (up to 500) and compares each new title by keyword. Filler words and "how" verbs such as call, message, book and buy are ignored. A title counts as a duplicate when its keywords are identical, or when at least two keywords are shared and they cover more than half of both titles. Tasks on different days never match, so a daily "Pick up kids" is fine.
  - "Book dentist appointment for Malli" matches "Take Malli to the dentist".
  - "Email Kasun about budget" doesn't match "Call Kasun about hotel project".
  - Duplicates are not saved and come back as `possible_duplicates: [{ title, existing }]`. Setting `allow_duplicate: true` on a task skips the check, after she confirms it's a different task.

### `list_tasks`
Read her tasks. Every argument is optional.
```json
{ "category": "work|personal|all", "status": "open|done|all",
  "from_date": "2026-10-20", "to_date": "2026-10-26",
  "include_undated": true, "search": "dentist" }
```
- **Returns:** up to 25 tasks, sorted by date and then time: `{ "tasks": [...], "more": 4 }`.
- **Filters:** the date and search filters are nested inside a single PostgREST `or` filter, because PostgREST takes only one. Characters that have meaning in PostgREST's filter syntax are removed from `search`.

### `update_tasks`
Reschedule, rename, change the category or priority, mark done, or reopen.
```json
{ "updates": [{ "task_id": "uuid", "due_date": "2026-10-25", "status": "done" }] }
```
- **Only the fields that are sent change.** `null` clears a field, and clearing `due_date` also clears `due_time`.
- **`status: done`** sets `completed_at`. `open` clears it.
- **Returns:** `{ "updated": [...], "not_found": [ids] }`

### `delete_tasks`
Soft-delete tasks she cancelled. The prompt tells the model to confirm first when deleting more than one task, or when unsure which one she means.
```json
{ "task_ids": ["uuid"] }
```
- **Returns:** `{ "deleted": [{ "id", "title" }], "not_found": [ids] }`

### What `agent-tool` sends back
`{ output, tasks?, deleted_ids? }`
- **`output`** is the small JSON passed to the model.
- **`tasks` and `deleted_ids`** carry the full changed rows, which the browser uses to update the side panel.

---

## 5. Frontend

- **Voice screen (`/`)**
  - Two columns on large screens: conversation on the left, an **"Added in this conversation"** panel on the right, grouped Work / Personal. On phones the panel sits below the conversation.
  - The panel shows tasks added by `add_tasks` during this conversation and stays current: later updates change a task in place, and deletions remove it.
  - While a tool is running, the status line says "Updating your tasks…".
- **Tasks page (`/tasks`)**
  - All of her tasks, in two columns, **Personal** and **Work**.
  - Each column lists open tasks by due date. Up to 20 recently finished tasks sit under a collapsible "Done" section. The page is read-only; changes are made by voice.
- **Code locations**
  - `hooks/use-voice-agent.ts`: tool-call handling and the panel's task list.
  - `lib/realtime/tools.ts`: runs a Gemini `toolCall` function call through `agent-tool`; `hooks/use-voice-agent.ts` returns the results in one `toolResponse`.
  - `components/tasks/task-item.tsx`: one task row, used by both screens.
  - `components/voice/session-tasks.tsx`: the side panel.
  - `app/tasks/page.tsx`: the Tasks page.

---

## 6. Deploy

```bash
supabase db push                       # applies the tasks migration
supabase functions deploy agent-tool
supabase functions deploy realtime-session
```

---

## 7. Known limitations

- **The side panel is in-memory.** It clears on page refresh; the tasks themselves are in the database and on `/tasks`.
- **No reminders yet.** A due time doesn't notify her; that would need a scheduled job plus push notifications.
- **Restoring deletions is database-only.** Deleted tasks are kept (`deleted_at`) but can't be restored from the app yet.
- **Tool calls during a reconnect can go unconfirmed.** If the connection drops while a tool runs, the change is saved but the model can't confirm it out loud.
- **Keyword matching, not meaning.** The duplicate check compares words, so "See the dentist" and "Malli's teeth checkup" won't match. Fuzzy matching in the database (`pg_trgm`) or embeddings would be the next step if this matters.
- **Changes cost one extra lookup.** "Move the dentist" for a task not mentioned in this conversation needs `list_tasks` first, which adds about a second.
- **"Today" follows the browser's timezone.** If she travels, it moves with her device.
