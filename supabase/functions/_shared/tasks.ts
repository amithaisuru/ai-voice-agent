// Task tools for the voice agent: the definitions the model sees (sent in the
// session config by realtime-session) and their implementations (run by
// agent-tool). Every query uses the caller's RLS-scoped client, so a user can
// only ever touch their own rows. See docs/TASKS.md.

import type { SupabaseContext } from "@supabase/server";

type Db = SupabaseContext["supabase"];

export type TaskRow = {
  id: string;
  title: string;
  notes: string | null;
  category: "personal" | "work";
  status: "open" | "done";
  priority: "normal" | "high";
  due_date: string | null;
  due_time: string | null;
  location: string | null;
  person_id: string | null;
  completed_at: string | null;
  created_at: string;
  person: { display_name: string } | null;
};

export const TASK_COLUMNS =
  "id, title, notes, category, status, priority, due_date, due_time, location, person_id, completed_at, created_at, person:people(display_name)";

const MAX_TASKS_PER_CALL = 15;
const LIST_LIMIT = 25;

// ---------------------------------------------------------------------------
// Tool definitions (Gemini Live function declarations)
//
// Schemas are standard JSON Schema, sent as `parametersJsonSchema`.
// BLOCKING makes the model wait for each result before it speaks, so it only
// confirms what was actually saved.

const taskFields = {
  title: { type: "string", description: "Short task title, at most 8 words, starting with a verb." },
  category: { type: "string", enum: ["personal", "work"] },
  due_date: { type: "string", description: "Due day as YYYY-MM-DD, resolved from what she said." },
  due_time: { type: "string", description: "Time as HH:MM in 24-hour format. Only if she gave a time." },
  priority: { type: "string", enum: ["normal", "high"] },
  person_name: { type: "string", description: "A name from her people list, if the task involves them." },
  location: { type: "string" },
  notes: { type: "string", description: "Extra detail she mentioned, briefly." },
};

export const TASK_TOOLS = [
  {
    name: "add_tasks",
    description:
      "Save new tasks she mentioned. Call once with all tasks from what she just said, after she has finished speaking. Tasks that look like one of her existing open tasks are not saved; they come back in possible_duplicates.",
    behavior: "BLOCKING",
    parametersJsonSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          maxItems: MAX_TASKS_PER_CALL,
          items: {
            type: "object",
            properties: {
              ...taskFields,
              allow_duplicate: {
                type: "boolean",
                description: "Set true only after she confirmed this is a different task from the possible duplicate.",
              },
            },
            required: ["title", "category"],
          },
        },
      },
      required: ["tasks"],
    },
  },
  {
    name: "list_tasks",
    description: "Get her tasks. Use whenever she asks what she has to do, instead of answering from memory.",
    behavior: "BLOCKING",
    parametersJsonSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: ["personal", "work", "all"] },
        status: { type: "string", enum: ["open", "done", "all"] },
        from_date: { type: "string", description: "YYYY-MM-DD, inclusive." },
        to_date: { type: "string", description: "YYYY-MM-DD, inclusive." },
        include_undated: { type: "boolean", description: "Include tasks without a due date. Default true." },
        search: { type: "string", description: "Words to match in the title or notes." },
      },
    },
  },
  {
    name: "update_tasks",
    description:
      "Change existing tasks: reschedule, rename, recategorise, set priority, mark done or reopen. Use task ids from earlier tool results; if you don't have the id, call list_tasks with a search first. Only include fields that change; use null to clear a field.",
    behavior: "BLOCKING",
    parametersJsonSchema: {
      type: "object",
      properties: {
        updates: {
          type: "array",
          maxItems: MAX_TASKS_PER_CALL,
          items: {
            type: "object",
            properties: {
              task_id: { type: "string" },
              ...taskFields,
              status: { type: "string", enum: ["open", "done"] },
            },
            required: ["task_id"],
          },
        },
      },
      required: ["updates"],
    },
  },
  {
    name: "delete_tasks",
    description:
      "Remove tasks she cancelled or asked to delete. Use task ids from earlier tool results; if you don't have the id, call list_tasks with a search first. Confirm with her first if removing more than one task or if unsure which she means. Do not use for finished tasks; mark those done with update_tasks.",
    behavior: "BLOCKING",
    parametersJsonSchema: {
      type: "object",
      properties: {
        task_ids: { type: "array", items: { type: "string" }, maxItems: MAX_TASKS_PER_CALL },
      },
      required: ["task_ids"],
    },
  },
];

// ---------------------------------------------------------------------------
// Execution

export type ToolResult = {
  /** Sent back to the model as the function response. Kept small. */
  output: Record<string, unknown>;
  /** Full rows of tasks that were added or changed, for the app's UI. */
  tasks?: TaskRow[];
  deleted_ids?: string[];
};

class ToolInputError extends Error {}

export async function runTaskTool(db: Db, name: string, args: unknown): Promise<ToolResult> {
  try {
    const input = isObject(args) ? args : {};
    switch (name) {
      case "add_tasks":
        return await addTasks(db, input);
      case "list_tasks":
        return await listTasks(db, input);
      case "update_tasks":
        return await updateTasks(db, input);
      case "delete_tasks":
        return await deleteTasks(db, input);
      default:
        return { output: { error: `Unknown tool ${name}` } };
    }
  } catch (err) {
    if (err instanceof ToolInputError) return { output: { error: err.message } };
    const message = isObject(err) && typeof err.message === "string" ? err.message : String(err);
    console.error(`Tool ${name} failed`, err);
    // Trigger limits raise check_violation with a readable message.
    if (isObject(err) && err.code === "23514" && /up to \d+/.test(message)) {
      return { output: { error: message } };
    }
    return { output: { error: "The task list could not be updated. Please try again." } };
  }
}

async function addTasks(db: Db, input: Record<string, unknown>): Promise<ToolResult> {
  const items = asArray(input.tasks, "tasks");
  if (items.length === 0) throw new ToolInputError("No tasks given.");

  const [people, openTasks] = await Promise.all([loadPeople(db), loadOpenTitles(db)]);
  const warnings: string[] = [];
  const duplicates: { title: string; existing: Record<string, unknown> }[] = [];
  const rows = items.flatMap((raw, i) => {
    const t = isObject(raw) ? raw : {};
    const row: Record<string, unknown> = {
      title: requiredText(t.title, `tasks[${i}].title`, 120),
      category: oneOf(t.category, ["personal", "work"], `tasks[${i}].category`),
      priority: t.priority == null ? "normal" : oneOf(t.priority, ["normal", "high"], `tasks[${i}].priority`),
      due_date: optionalDate(t.due_date, `tasks[${i}].due_date`),
      due_time: optionalTime(t.due_time, `tasks[${i}].due_time`),
      location: optionalText(t.location, 120),
      notes: optionalText(t.notes, 500),
      source: "voice",
    };
    if (row.due_time && !row.due_date) throw new ToolInputError(`tasks[${i}] has a time but no due_date.`);
    if (t.allow_duplicate !== true) {
      const existing = findSimilar(openTasks, row.title as string, row.due_date as string | null);
      if (existing) {
        duplicates.push({ title: row.title as string, existing: summarize(existing) });
        return [];
      }
    }
    if (typeof t.person_name === "string" && t.person_name.trim()) {
      row.person_id = matchPerson(people, t.person_name, warnings);
    }
    return [row];
  });

  let added: TaskRow[] = [];
  if (rows.length > 0) {
    const { data, error } = await db.from("tasks").insert(rows).select(TASK_COLUMNS);
    if (error) throw error;
    added = (data ?? []) as unknown as TaskRow[];
  }
  return {
    output: {
      added: added.map(summarize),
      ...(duplicates.length
        ? {
          possible_duplicates: duplicates,
          note:
            "Tasks in possible_duplicates were NOT saved because she already has a similar open task. Ask her briefly if it is the same task. If the same with new details, update the existing task. If different, call add_tasks again with allow_duplicate true.",
        }
        : {}),
      ...(warnings.length ? { warnings } : {}),
    },
    tasks: added,
  };
}

async function listTasks(db: Db, input: Record<string, unknown>): Promise<ToolResult> {
  const category = input.category == null ? "all" : oneOf(input.category, ["personal", "work", "all"], "category");
  const status = input.status == null ? "open" : oneOf(input.status, ["open", "done", "all"], "status");
  const from = optionalDate(input.from_date, "from_date");
  const to = optionalDate(input.to_date, "to_date");
  const includeUndated = input.include_undated !== false;
  // Strip characters that have meaning in PostgREST filter syntax.
  const search = optionalText(input.search, 60)?.replace(/[%_,.()*:"\\]/g, " ").trim();

  let query = db
    .from("tasks")
    .select(TASK_COLUMNS, { count: "exact" })
    .is("deleted_at", null)
    .order("due_date", { ascending: true, nullsFirst: false })
    .order("due_time", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: true })
    .limit(LIST_LIMIT);

  if (category !== "all") query = query.eq("category", category);
  if (status !== "all") query = query.eq("status", status);

  // PostgREST takes one `or` filter, so nest the date and search conditions inside it.
  const groups: string[] = [];
  if (from || to) {
    const range = [from && `due_date.gte.${from}`, to && `due_date.lte.${to}`].filter(Boolean).join(",");
    groups.push(includeUndated ? `or(and(${range}),due_date.is.null)` : `and(${range})`);
  } else if (!includeUndated) {
    query = query.not("due_date", "is", null);
  }
  if (search) groups.push(`or(title.ilike."*${search}*",notes.ilike."*${search}*")`);
  if (groups.length > 0) query = query.or(`and(${groups.join(",")})`);

  const { data, error, count } = await query;
  if (error) throw error;
  const tasks = (data ?? []) as unknown as TaskRow[];
  const more = Math.max(0, (count ?? tasks.length) - tasks.length);
  return { output: { tasks: tasks.map(summarize), ...(more ? { more } : {}) } };
}

async function updateTasks(db: Db, input: Record<string, unknown>): Promise<ToolResult> {
  const items = asArray(input.updates, "updates");
  if (items.length === 0) throw new ToolInputError("No updates given.");

  const people = await loadPeople(db);
  const warnings: string[] = [];
  const updated: TaskRow[] = [];
  const notFound: string[] = [];

  for (const [i, raw] of items.entries()) {
    const u = isObject(raw) ? raw : {};
    const id = requiredId(u.task_id, `updates[${i}].task_id`);
    const patch: Record<string, unknown> = {};
    if ("title" in u) patch.title = requiredText(u.title, `updates[${i}].title`, 120);
    if ("category" in u) patch.category = oneOf(u.category, ["personal", "work"], `updates[${i}].category`);
    if ("priority" in u) patch.priority = oneOf(u.priority, ["normal", "high"], `updates[${i}].priority`);
    if ("due_date" in u) patch.due_date = optionalDate(u.due_date, `updates[${i}].due_date`);
    if ("due_time" in u) patch.due_time = optionalTime(u.due_time, `updates[${i}].due_time`);
    if ("location" in u) patch.location = optionalText(u.location, 120);
    if ("notes" in u) patch.notes = optionalText(u.notes, 500);
    if ("person_name" in u) {
      patch.person_id = typeof u.person_name === "string" && u.person_name.trim()
        ? matchPerson(people, u.person_name, warnings)
        : null;
    }
    if ("status" in u) {
      patch.status = oneOf(u.status, ["open", "done"], `updates[${i}].status`);
      patch.completed_at = patch.status === "done" ? new Date().toISOString() : null;
    }
    // Clearing the day also clears the time (the table requires a day for a time).
    if (patch.due_date === null) patch.due_time = null;
    if (Object.keys(patch).length === 0) continue;

    const { data, error } = await db
      .from("tasks")
      .update(patch)
      .eq("id", id)
      .is("deleted_at", null)
      .select(TASK_COLUMNS)
      .maybeSingle();
    if (error) {
      if (error.code === "23514" && /due_time/.test(error.message)) {
        throw new ToolInputError(`updates[${i}] sets a time on a task without a due_date.`);
      }
      throw error;
    }
    if (data) updated.push(data as unknown as TaskRow);
    else notFound.push(id);
  }

  return {
    output: {
      updated: updated.map(summarize),
      ...(notFound.length ? { not_found: notFound } : {}),
      ...(warnings.length ? { warnings } : {}),
    },
    tasks: updated,
  };
}

async function deleteTasks(db: Db, input: Record<string, unknown>): Promise<ToolResult> {
  const ids = asArray(input.task_ids, "task_ids").map((id, i) => requiredId(id, `task_ids[${i}]`));
  if (ids.length === 0) throw new ToolInputError("No task ids given.");

  const { data, error } = await db
    .from("tasks")
    .update({ deleted_at: new Date().toISOString() })
    .in("id", ids)
    .is("deleted_at", null)
    .select("id, title");
  if (error) throw error;
  const deleted = (data ?? []) as { id: string; title: string }[];
  const notFound = ids.filter((id) => !deleted.some((d) => d.id === id));
  return {
    output: { deleted, ...(notFound.length ? { not_found: notFound } : {}) },
    deleted_ids: deleted.map((d) => d.id),
  };
}

// ---------------------------------------------------------------------------
// Duplicate detection (server-side, so the model never needs the full list)

// Upper bound on open tasks compared per add_tasks call (the table caps open tasks at 200).
const MAX_COMPARED = 500;

// Words that say how, not what: "Call Kasun about hotel" and "Message Kasun about hotel" are the same task.
const IGNORED_WORDS = new Set([
  "a", "an", "the", "to", "for", "of", "with", "and", "about", "on", "at", "in", "my", "her", "his",
  "call", "message", "email", "text", "phone", "ask", "tell", "remind", "check", "follow", "up",
  "book", "buy", "get", "take", "make", "send", "go", "do", "attend", "join", "pick", "schedule",
]);

async function loadOpenTitles(db: Db): Promise<TaskRow[]> {
  const { data, error } = await db
    .from("tasks")
    .select(TASK_COLUMNS)
    .is("deleted_at", null)
    .eq("status", "open")
    .limit(MAX_COMPARED);
  if (error) throw error;
  return (data ?? []) as unknown as TaskRow[];
}

function keywords(title: string): Set<string> {
  const words = title
    .toLowerCase()
    .replace(/'s\b/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !IGNORED_WORDS.has(w));
  return new Set(words);
}

/**
 * An open task whose title means roughly the same thing: identical keywords,
 * or at least two shared keywords covering more than half of both titles.
 * Tasks on different days are never duplicates ("Pick up kids" on Monday and Tuesday).
 */
export function findSimilar(open: TaskRow[], title: string, dueDate: string | null): TaskRow | undefined {
  const wanted = keywords(title);
  if (wanted.size === 0) return undefined;
  let best: { task: TaskRow; score: number } | undefined;
  for (const task of open) {
    if (dueDate && task.due_date && dueDate !== task.due_date) continue;
    const have = keywords(task.title);
    const shared = [...wanted].filter((w) => have.has(w)).length;
    const union = new Set([...wanted, ...have]).size;
    const score = union === 0 ? 0 : shared / union;
    const identical = shared === wanted.size && shared === have.size;
    if ((identical || (shared >= 2 && score > 0.5)) && (!best || score > best.score)) {
      best = { task, score };
    }
  }
  return best?.task;
}

// ---------------------------------------------------------------------------
// Helpers

function summarize(t: TaskRow): Record<string, unknown> {
  return omitEmpty({
    id: t.id,
    title: t.title,
    category: t.category,
    status: t.status,
    due: t.due_date ? spokenDue(t) : null,
    priority: t.priority === "high" ? "high" : null,
    person: t.person?.display_name ?? null,
    location: t.location,
    notes: t.notes,
  });
}

// "Sat 24 Oct 15:00". due_date is a plain date, so format it in UTC to avoid shifting the day.
function spokenDue(t: TaskRow): string {
  const day = new Date(`${t.due_date}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return t.due_time ? `${day.replace(",", "")} ${t.due_time.slice(0, 5)}` : day.replace(",", "");
}

type PersonNames = { id: string; names: string[] };

async function loadPeople(db: Db): Promise<PersonNames[]> {
  const { data, error } = await db.from("people").select("id, display_name, person_aliases(alias)");
  if (error) throw error;
  return (data ?? []).map((p: { id: string; display_name: string; person_aliases: { alias: string }[] }) => ({
    id: p.id,
    names: [p.display_name, ...p.person_aliases.map((a) => a.alias)].map((n) => n.toLowerCase()),
  }));
}

function matchPerson(people: PersonNames[], name: string, warnings: string[]): string | null {
  const wanted = name.trim().toLowerCase();
  const exact = people.find((p) => p.names.includes(wanted));
  const firstName = people.find((p) => p.names.some((n) => n.split(" ")[0] === wanted));
  const match = exact ?? firstName;
  if (!match) warnings.push(`"${name}" is not in her people list; saved without a link.`);
  return match?.id ?? null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asArray(v: unknown, field: string): unknown[] {
  if (!Array.isArray(v)) throw new ToolInputError(`${field} must be a list.`);
  if (v.length > MAX_TASKS_PER_CALL) throw new ToolInputError(`At most ${MAX_TASKS_PER_CALL} items per call.`);
  return v;
}

function requiredText(v: unknown, field: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) throw new ToolInputError(`${field} is required.`);
  return v.trim().slice(0, max);
}

function optionalText(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

function oneOf<T extends string>(v: unknown, allowed: T[], field: string): T {
  if (typeof v !== "string" || !allowed.includes(v as T)) {
    throw new ToolInputError(`${field} must be one of ${allowed.join(", ")}.`);
  }
  return v as T;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requiredId(v: unknown, field: string): string {
  if (typeof v !== "string" || !UUID.test(v.trim())) throw new ToolInputError(`${field} is not a valid task id.`);
  return v.trim();
}

function optionalDate(v: unknown, field: string): string | null {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    throw new ToolInputError(`${field} must be YYYY-MM-DD.`);
  }
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
    throw new ToolInputError(`${field} is not a real date.`);
  }
  return v;
}

function optionalTime(v: unknown, field: string): string | null {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) {
    throw new ToolInputError(`${field} must be HH:MM (24-hour).`);
  }
  return v;
}

function omitEmpty(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));
}
