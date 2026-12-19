import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AudioLines, BriefcaseBusiness, Heart, Sparkles } from "lucide-react";
import { AppNav, Brand } from "@/components/app-nav";
import { TaskItem } from "@/components/tasks/task-item";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";
import {
  CATEGORY_LABELS,
  compareTasks,
  TASK_SELECT,
  type Task,
  type TaskCategory,
} from "@/lib/tasks";

export const metadata: Metadata = {
  title: "Tasks · Voice Agent",
};

// Recently finished tasks shown under each category.
const DONE_LIMIT = 20;

export default function TasksPage() {
  return (
    <main className="app-shell flex-1">
      <header className="app-header">
        <Brand />
        <AppNav active="/tasks" />
        <Button
          variant="ghost"
          size="icon"
          className="size-11 rounded-full text-muted-foreground"
          asChild
        >
          <Link href="/">
            <AudioLines className="size-[18px]" />
            <span className="sr-only">Back to voice</span>
          </Link>
        </Button>
      </header>
      <div className="page-intro">
        <p className="eyebrow mb-3">LESS TO REMEMBER. MORE ROOM TO LIVE.</p>
        <h1>
          Your thoughts, in order<span className="text-blue-400">.</span>
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          Everything you&apos;ve captured, with a little space for work and
          life.
        </p>
      </div>
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <TaskBoard />
      </Suspense>
    </main>
  );
}

// Reads the session cookie, so it renders per request behind the Suspense boundary.
async function TaskBoard() {
  // getClaims() checks token expiry with Date.now(); opt out of prerendering first.
  await connection();
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims) redirect("/login");

  const { data: rows, error } = await supabase
    .from("tasks")
    .select(TASK_SELECT)
    .is("deleted_at", null)
    .order("due_date", { ascending: true, nullsFirst: false });
  if (error) throw new Error(`Could not load tasks: ${error.message}`);
  const tasks = (rows ?? []) as unknown as Task[];

  return (
    <div className="grid items-start gap-5 md:grid-cols-2">
      {(["personal", "work"] as TaskCategory[]).map((category) => (
        <CategoryColumn
          key={category}
          category={category}
          tasks={tasks.filter((t) => t.category === category)}
        />
      ))}
    </div>
  );
}

function CategoryColumn({
  category,
  tasks,
}: {
  category: TaskCategory;
  tasks: Task[];
}) {
  const open = tasks.filter((t) => t.status === "open").sort(compareTasks);
  const done = tasks
    .filter((t) => t.status === "done")
    .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""))
    .slice(0, DONE_LIMIT);

  return (
    <section
      className="surface-panel flex flex-col gap-5 p-5 sm:p-6"
      aria-labelledby={`${category}-heading`}
    >
      <h2
        id={`${category}-heading`}
        className="flex items-center justify-between text-base font-medium"
      >
        <span className="flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-xl bg-blue-400/10 text-blue-300">
            {category === "work" ? (
              <BriefcaseBusiness className="size-4" />
            ) : (
              <Heart className="size-4" />
            )}
          </span>
          {CATEGORY_LABELS[category]}
        </span>
        <span className="rounded-full border px-2.5 py-1 text-xs font-normal text-muted-foreground">
          {open.length} open
        </span>
      </h2>

      {open.length === 0 ? (
        <div className="rounded-2xl border border-dashed px-5 py-10 text-center">
          <Sparkles className="mx-auto mb-3 size-5 text-blue-300/60" />
          <p className="text-sm text-blue-100">A little breathing room.</p>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            No open tasks here. Add one in your next conversation.
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {open.map((task) => (
            <TaskItem key={task.id} task={task} />
          ))}
        </ul>
      )}

      {done.length > 0 && (
        <details className="group">
          <summary className="min-h-11 cursor-pointer py-3 text-sm text-muted-foreground select-none">
            Done ({done.length})
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {done.map((task) => (
              <TaskItem key={task.id} task={task} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
