// Runs one tool call requested by the voice model.
//
// The model asks for a tool over the browser's data channel; the browser
// forwards { name, arguments } here with the user's JWT, then returns `output`
// to the model. Queries use the caller's RLS-scoped client, and only the task
// tools in _shared/tasks.ts are allowed.

import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { runTaskTool, TASK_TOOLS } from "../_shared/tasks.ts";

const ALLOWED = new Set(TASK_TOOLS.map((t) => t.name));

export default {
  fetch: withSupabase({ auth: "user" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    }

    const body = await req.json().catch(() => null);
    const name = typeof body?.name === "string" ? body.name : "";
    if (!ALLOWED.has(name)) {
      return Response.json({ output: { error: `Unknown tool ${name}` } });
    }

    // The model sends arguments as a JSON string.
    let args: unknown = body.arguments;
    if (typeof args === "string") {
      try {
        args = JSON.parse(args || "{}");
      } catch {
        return Response.json({ output: { error: "Arguments were not valid JSON." } });
      }
    }

    // Tool problems are returned as data with status 200 so the model can explain them.
    return Response.json(await runTaskTool(ctx.supabase, name, args));
  }),
};
