import type { Task } from "@/api/client";
import { useNow } from "@/shared/hooks/use-now";
import { EmptyState } from "@/shared/ui/empty-state";
import { untilNextRun } from "@/shared/utils/time";

// The tasks running now, highlighted, then the ones still to run with when they run next
export function QueueList({
  running = [],
  upcoming = [],
  empty,
}: {
  running?: Task[];
  upcoming?: Task[];
  empty: string;
}) {
  if (running.length === 0 && upcoming.length === 0) return <EmptyState>{empty}</EmptyState>;
  return (
    <div className="flex flex-col">
      {running.map((task) => (
        <RunningTask key={`now-${task.command}`} task={task} />
      ))}
      {upcoming.length > 0 && <UpcomingTasks tasks={upcoming} />}
    </div>
  );
}

const ROW = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3";
const WHEN = "text-right text-xs tabular-nums text-subtle";

function RunningTask({ task }: { task: Task }) {
  return (
    <div className={`${ROW} -mx-2 rounded-alas-sm bg-accent-soft px-2 py-2.5`}>
      <strong>{task.command}</strong>
      <span className={WHEN}>running now</span>
    </div>
  );
}

// One clock for the list, ticking only while a task has a time to count down to
function UpcomingTasks({ tasks }: { tasks: Task[] }) {
  const now = useNow(tasks.some((task) => task.nextRun) ? 1000 : null);
  return tasks.map((task) => (
    <div
      key={task.command}
      className={`${ROW} border-b border-edge px-0.5 py-2.25 last:border-b-0`}
    >
      <span>{task.command}</span>
      <span className={WHEN} title={task.nextRun ?? undefined}>
        {task.nextRun ? untilNextRun(task.nextRun, now) : "not scheduled"}
      </span>
    </div>
  ));
}
