<API_TASKS>
Before responding to any non-trivial API engineering task — designing, implementing, mocking, testing, monitoring, documenting, or deploying an API or Postman Flow — read `postman/skills/api-engineer/SKILL.md` and follow it. It is the default entry point for API work in this repository. Pure questions and trivial one-line edits do not need it.
</API_TASKS>

<API_DOCS>
## Edge Function API docs must stay current

Supabase Edge Functions (`supabase/functions/*`) are a public API: a mobile app is built against them. Their documentation is part of every change to them.

- **Contract:** `postman/specs/voice-agent-edge-functions.yaml` (OpenAPI 3.1). It documents every function: auth, request and response schemas, every status code with a handling hint, examples, and limits.
- **Flows:** `docs/api/README.md` covers what the spec can't: the sign-in flow, the WebRTC voice session, the tool-call loop, People enrollment, and the tables clients use directly.
- **Generated:** `postman/collections/Voice Agent Edge Functions/` is built from the spec. Never edit it by hand.

When you change anything under `supabase/functions/` (a new function, a changed request/response, a status code, a limit, an auth mode, a tool in `_shared/tasks.ts`) or a table clients use directly:
1. Update the spec and, if a flow or table changed, `docs/api/README.md`, in the same change. Keep examples realistic and in sync with the code's constants.
2. Run `node scripts/api-docs.mjs build`. It lints the spec, regenerates the collection (adding the bearer token to user requests) and records source hashes.
3. Run `node scripts/api-docs.mjs check`. It must pass before you finish. It fails when a function is undocumented, tool names differ between code and spec, or function code changed after the last build.

Never run `build` just to make `check` pass without reviewing the docs against the code change.
Breaking changes to a request or response shape need a note at the top of `docs/api/README.md` and should be avoided; prefer adding optional fields.
</API_DOCS>
