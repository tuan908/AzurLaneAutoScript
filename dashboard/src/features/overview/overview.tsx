import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import type { InstancePolicy, InstanceStatus } from "@/api/client";
import { useNow } from "@/shared/hooks/use-now";
import { Button } from "@/shared/ui/button";
import { Card } from "@/shared/ui/card";
import { DetailList } from "@/shared/ui/detail-list";
import { Metric } from "@/shared/ui/metric";
import { QueryContent } from "@/shared/ui/query-content";
import { since } from "@/shared/utils/time";

import { useDashboardRoute, type Tab } from "../instances/navigation";
import { healthTone } from "../instances/status";
import { useWorkspaceStatus } from "../instances/workspace";
import { LogPeek } from "../logs/log-preview";
import { tasksQuery } from "../scheduler/queries";
import { QueueList } from "../scheduler/queue-list";

const UP_NEXT_COUNT = 7;

export function Overview() {
  const status = useWorkspaceStatus();
  const { go } = useDashboardRoute();
  return (
    <>
      <OverviewMetrics status={status} />
      <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] rail:min-h-80 rail:flex-1">
        <UpNext instanceId={status.id} />
        <LogPeek id={status.id} onOpen={() => go(status.id, "logs")} />
      </div>
      <ProcessCard status={status} />
    </>
  );
}

// A card's link to the tab that shows the rest
function TabLink({ tab, children }: { tab: Tab; children: ReactNode }) {
  const { id } = useWorkspaceStatus();
  const { go } = useDashboardRoute();
  return (
    <Button variant="ghost" size="small" onClick={() => go(id, tab)}>
      {children}
    </Button>
  );
}

function UpNext({ instanceId }: { instanceId: string }) {
  const tasks = useQuery(tasksQuery(instanceId));
  return (
    <Card heading="Up next" action={<TabLink tab="scheduler">Full schedule</TabLink>}>
      <QueryContent query={tasks} label="task queue">
        {(data) => (
          <QueueList
            running={data.running}
            upcoming={[...data.pending, ...data.waiting].slice(0, UP_NEXT_COUNT)}
            empty="No tasks are scheduled."
          />
        )}
      </QueryContent>
    </Card>
  );
}

const localTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : "—");

function recoverySummary(policy: InstancePolicy) {
  const on = [
    policy.autoRestart && "restart on crash",
    policy.restartOnStall && `restart after ${policy.stallMinutes} min stall`,
  ].filter(Boolean);
  return on.join(", ") || "off";
}

function ProcessCard({ status }: { status: InstanceStatus }) {
  const health = status.health;
  const policy = health?.recovery.policy;
  return (
    <Card heading="Process" action={<TabLink tab="health">Health and recovery</TabLink>}>
      <DetailList
        details={[
          {
            label: "Health",
            value: health
              ? `${healthTone(status).label}${health.detail ? ` — ${health.detail}` : ""}`
              : "Not checked yet",
          },
          { label: "Recovery", value: policy ? recoverySummary(policy) : "—" },
          { label: "Process ID", value: status.processId ?? "—", code: true },
          { label: "Started", value: localTime(status.startedAt) },
          { label: "Stopped", value: localTime(status.stoppedAt) },
          { label: "Exit code", value: status.exitCode ?? "—", code: true },
        ]}
      />
    </Card>
  );
}

function OverviewMetrics({ status }: { status: InstanceStatus }) {
  const alive = status.state === "running" || status.state === "starting";
  const now = useNow((alive && status.startedAt) || status.lastActivityAt ? 1000 : null);
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3 max-phone:grid-cols-2">
      <Metric label="Current task">{status.currentTask ?? (alive ? "Waiting" : "—")}</Metric>
      <Metric label="Uptime">{alive ? since(status.startedAt, now) : "—"}</Metric>
      <Metric label="Last activity">
        {status.lastActivityAt ? (
          <>
            {since(status.lastActivityAt, now)} <small>ago</small>
          </>
        ) : (
          "—"
        )}
      </Metric>
      <Metric label="Tasks this run">
        {status.taskSuccesses ?? 0} <small>done</small>
        {status.taskFailures ? (
          <>
            {" "}
            · <span className="text-bad">{status.taskFailures}</span> <small>failed</small>
          </>
        ) : null}
      </Metric>
    </dl>
  );
}
