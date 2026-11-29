import { useQuery } from "@tanstack/react-query";

import type { recoveryService } from "@/api/client";
import { Card } from "@/shared/ui/card";
import { QueryContent } from "@/shared/ui/query-content";
import { ToneDot } from "@/shared/ui/status-badge";

import { recoveryQuery } from "./queries";

type Entry = Awaited<ReturnType<typeof recoveryService.snapshot>>["history"][number];

const ACTION_TONE: Record<string, string> = {
  restarted: "ok",
  scheduled: "warn",
  gave_up: "bad",
  restart_failed: "bad",
};

export function RecoveryHistory({ instanceId }: { instanceId: string }) {
  const recovery = useQuery(recoveryQuery());
  return (
    <Card
      heading="Recovery history"
      description="newest first, kept until the server restarts"
      className="rail:flex-1"
    >
      <QueryContent query={recovery} label="recovery history">
        {(data) => (
          <Timeline entries={data.history.filter((entry) => entry.instanceId === instanceId)} />
        )}
      </QueryContent>
    </Card>
  );
}

function Timeline({ entries }: { entries: Entry[] }) {
  if (entries.length === 0)
    return (
      <div className="py-4.5 text-center text-body text-subtle">
        No recovery actions for this instance.
      </div>
    );
  return (
    <ol className="flex flex-col">
      {entries.map((entry) => (
        <TimelineEntry key={`${entry.time}|${entry.action}|${entry.reason}`} entry={entry} />
      ))}
    </ol>
  );
}

// A line joins each dot to the next; the last entry has none
function TimelineEntry({ entry }: { entry: Entry }) {
  return (
    <li className="relative grid grid-cols-[16px_minmax(0,1fr)] gap-2.5 pb-3.5 before:absolute before:top-3.5 before:bottom-0 before:left-1.75 before:w-0.5 before:bg-edge last:before:hidden">
      <ToneDot tone={ACTION_TONE[entry.action] ?? "idle"} />
      <div>
        <div className="text-body font-semibold">
          {entry.action.replace("_", " ")} <span className="text-subtle">· {entry.reason}</span>
        </div>
        <div className="text-right text-xs tabular-nums text-subtle">
          {new Date(entry.time).toLocaleString()}
          {entry.detail ? ` — ${entry.detail}` : ""}
        </div>
      </div>
    </li>
  );
}
