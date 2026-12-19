import {
  CalendarClock,
  CheckCircle2,
  Circle,
  MapPin,
  User,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDue, type Task } from "@/lib/tasks";
import { cn } from "@/lib/utils";

export function TaskItem({ task }: { task: Task }) {
  const due = formatDue(task);
  const done = task.status === "done";

  return (
    <li className="flex gap-3 rounded-xl border border-blue-200/8 bg-blue-200/3 p-4">
      {done ? (
        <CheckCircle2
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          aria-label="Done"
        />
      ) : (
        <Circle
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          aria-label="Open"
        />
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <p
          className={cn(
            "text-sm font-medium break-words",
            done && "text-muted-foreground line-through",
          )}
        >
          {task.title}
          {task.priority === "high" && !done && (
            <Badge variant="destructive" className="ml-2 align-middle">
              High
            </Badge>
          )}
        </p>
        {(due || task.person || task.location) && (
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {due && (
              <span className="inline-flex items-center gap-1">
                <CalendarClock className="size-3" />
                {due}
              </span>
            )}
            {task.person && (
              <span className="inline-flex items-center gap-1">
                <User className="size-3" />
                {task.person.display_name}
              </span>
            )}
            {task.location && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="size-3" />
                {task.location}
              </span>
            )}
          </p>
        )}
        {task.notes && (
          <p className="text-xs text-muted-foreground">{task.notes}</p>
        )}
      </div>
    </li>
  );
}
