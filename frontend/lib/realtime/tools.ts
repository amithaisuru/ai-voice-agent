import { FunctionsHttpError, type SupabaseClient } from "@supabase/supabase-js";
import type { Task } from "@/lib/tasks";
import type { GeminiFunctionCall } from "./events";

/** What agent-tool returns: `output` goes to the model, the rest to the UI. */
export type ToolResult = {
  output: Record<string, unknown>;
  tasks?: Task[];
  deleted_ids?: string[];
};

/** Runs one tool call on the server. Failures become an error output the model can explain. */
export async function runToolCall(supabase: SupabaseClient, call: GeminiFunctionCall): Promise<ToolResult> {
  const { data, error } = await supabase.functions.invoke<ToolResult>("agent-tool", {
    body: { name: call.name, arguments: call.args ?? {} },
  });
  if (error || !data) {
    const status = error instanceof FunctionsHttpError ? (error.context as Response).status : 0;
    console.error(`Tool ${call.name} failed`, status, error);
    return {
      output: {
        error: status === 401 ? "Her login has expired; ask her to sign in again." : "The task service is unavailable right now.",
      },
    };
  }
  return data;
}
