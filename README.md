# AI Voice Agent

A hands-free voice-based personal assistant powered by the **Gemini Live API** over WebSocket, **Next.js**, and **Supabase**. Speak naturally to capture Personal and Work tasks, manage your schedule, and enroll people with spoken aliases.

## Screenshots

| | |
|---|---|
| ![Screenshot 1](./screenshots/Screenshot%202026-12-19%20232316.png) | ![Screenshot 2](./screenshots/Screenshot%202026-12-19%20232323.png) |
| ![Screenshot 3](./screenshots/Screenshot%202026-12-19%20232332.png) | ![Screenshot 4](./screenshots/Screenshot%202026-12-19%20232347.png) |

## Features

- **Hands-free voice conversation:** Continuous listening with automatic turn detection and barge-in support.
- **Task capture:** Automatically splits spoken streams into **Personal** and **Work** tasks with due dates, times, priorities, and duplicate detection.
- **People & spoken aliases:** Register contacts and how you pronounce their names so the assistant recognizes and links them accurately.
- **PIN-only authentication:** 6-digit PIN login backed by Supabase Auth and rate-limited Edge Functions.

## Tech Stack

- **Frontend:** Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui
- **Voice & AI:** Gemini Live API (`BidiGenerateContentConstrained` WebSocket)
- **Backend:** Supabase (Postgres with RLS, Auth, Deno Edge Functions)

## Documentation

- [Architecture Overview](docs/ARCHITECTURE.md)
- [Task Capture & System Prompt](docs/TASKS.md)
- [Edge Function API Docs](docs/api/README.md)

## Local Development

1. **Start Supabase & apply migrations:**
   ```bash
   npx supabase start
   ```

2. **Serve Edge Functions:**
   ```bash
   npx supabase functions serve --env-file supabase/functions/.env
   ```

3. **Create a user (from `frontend/`):**
   ```bash
   cd frontend
   npm run create-user -- <username> ["Display Name"]
   ```

4. **Run the frontend:**
   ```bash
   npm run dev
   ```

## Repository

https://github.com/amithaisuru/ai-voice-agent
