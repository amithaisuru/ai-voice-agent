import Link from "next/link";
import { ArrowUpRight, Check, ListTodo, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TaskItem } from "@/components/tasks/task-item";
import {
  CATEGORY_LABELS,
  compareTasks,
  type Task,
  type TaskCategory,
} from "@/lib/tasks";

type Props = {
  tasks: Task[];
  updating: boolean;
  onOpenAll: () => void;
};

/** Tasks the agent added during this conversation, grouped Work / Personal. */
export function SessionTasks({ tasks, updating, onOpenAll }: Props) {
  return (
    <aside
      className="surface-panel flex flex-col gap-5 p-5 sm:p-6"
      aria-label="Tasks from this conversation"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2.5 text-sm font-medium">
          <ListTodo className="size-4 text-blue-400" />
          From this conversation
        </h2>
        {updating && (
          <span
            className="flex items-center gap-1 text-xs text-muted-foreground"
            aria-live="polite"
          >
            <Loader2 className="size-3 animate-spin" />
            Updating…
          </span>
        )}
      </div>

      {tasks.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-dashed border-blue-200/10 px-4 py-9 text-center">
          <span className="mb-4 flex size-11 items-center justify-center rounded-2xl border border-blue-200/10 bg-blue-400/5 text-blue-300">
            <Check className="size-5" strokeWidth={1.5} />
          </span>
          <p className="text-sm font-medium text-blue-100/90">
            You talk. I&apos;ll keep track.
          </p>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            Tasks you add as we talk will find their home right here.
          </p>
        </div>
      ) : (
        (["work", "personal"] as TaskCategory[]).map((category) => {
          const group = tasks
            .filter((t) => t.category === category)
            .sort(compareTasks);
          if (group.length === 0) return null;
          return (
            <section key={category} className="flex flex-col gap-2">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {CATEGORY_LABELS[category]} · {group.length}
              </h3>
              <ul className="flex flex-col gap-2">
                {group.map((task) => (
                  <TaskItem key={task.id} task={task} />
                ))}
              </ul>
            </section>
          );
        })
      )}

      <Button
        variant="ghost"
        className="h-11 w-full justify-between rounded-xl border border-blue-200/10 text-xs text-blue-200"
        asChild
      >
        <Link href="/tasks" onClick={onOpenAll}>
          View all tasks <ArrowUpRight className="size-3.5" />
        </Link>
      </Button>
    </aside>
  );
}
