// Mirrors TaskRow / TASK_COLUMNS in supabase/functions/_shared/tasks.ts.
export type TaskCategory = "personal" | "work";

export type Task = {
  id: string;
  title: string;
  notes: string | null;
  category: TaskCategory;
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

export const TASK_SELECT =
  "id, title, notes, category, status, priority, due_date, due_time, location, person_id, completed_at, created_at, person:people(display_name)";

export const CATEGORY_LABELS: Record<TaskCategory, string> = {
  personal: "Personal",
  work: "Work",
};

/** "Sat 24 Oct, 15:00". due_date is a plain date, so format it in UTC to keep the day. */
export function formatDue(task: Pick<Task, "due_date" | "due_time">): string | null {
  if (!task.due_date) return null;
  const day = new Date(`${task.due_date}T00:00:00Z`)
    .toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    .replace(",", "");
  return task.due_time ? `${day}, ${task.due_time.slice(0, 5)}` : day;
}

/** Dated tasks first (by day, then time), then undated, oldest first. */
export function compareTasks(a: Task, b: Task): number {
  const key = (t: Task) => `${t.due_date ?? "9999-99-99"} ${t.due_time ?? "99:99"} ${t.created_at}`;
  return key(a).localeCompare(key(b));
}
