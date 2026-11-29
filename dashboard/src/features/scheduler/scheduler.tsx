import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { Card } from "@/shared/ui/card";
import { EmptyState } from "@/shared/ui/empty-state";
import { QueryContent } from "@/shared/ui/query-content";
import { StatusBadge } from "@/shared/ui/status-badge";

import { useWorkspaceStatus } from "../instances/workspace";
import { useLogs } from "../logs/log-store";
import { recentCompletions, type Completion } from "./completions";
import { tasksQuery } from "./queries";
import { QueueList } from "./queue-list";

export function Scheduler() {
  const status = useWorkspaceStatus();
  const tasks = useQuery(tasksQuery(status.id));
  return (
    <>
      <QueryContent query={tasks} label="task queue">
        {(data) => (
          <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))]">
            <Card heading="Running">
              <QueueList running={data.running} empty="Nothing is running." />
            </Card>
            <Card heading="Pending" description="due, in priority order">
              <QueueList upcoming={data.pending} empty="No pending tasks." />
            </Card>
            <Card heading="Waiting" description="by next run">
              <QueueList upcoming={data.waiting} empty="No waiting tasks." />
            </Card>
          </div>
        )}
      </QueryContent>
      <RecentCompletions instanceId={status.id} />
    </>
  );
}

// Read from the live log, so it re-renders on new lines without touching the queues above
function RecentCompletions({ instanceId }: { instanceId: string }) {
  const lines = useLogs(instanceId);
  const history = useMemo(() => recentCompletions(lines), [lines]);
  return (
    <Card heading="Recent task completions" description="from the live log">
      {history.length ? (
        <ol className="flex flex-col">
          {history.map((c) => (
            <CompletionRow key={c.seq} completion={c} />
          ))}
        </ol>
      ) : (
        <EmptyState>No completed tasks in the live log.</EmptyState>
      )}
    </Card>
  );
}

function CompletionRow({ completion: c }: { completion: Completion }) {
  return (
    <li className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-3 border-b border-edge px-0.5 py-2 last:border-b-0">
      <span className="font-code text-xs text-subtle">{c.time ?? "—"}</span>
      <span className="truncate font-medium">{c.task}</span>
      {c.result && (
        <StatusBadge tone={c.result === "success" ? "ok" : "bad"}>{c.result}</StatusBadge>
      )}
    </li>
  );
}
