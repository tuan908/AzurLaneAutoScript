import { useQuery } from "@tanstack/react-query";

import type { healthService } from "@/api/client";
import { Card } from "@/shared/ui/card";
import { QueryContent } from "@/shared/ui/query-content";
import { ToneDot } from "@/shared/ui/status-badge";

import { healthDetailsQuery } from "./queries";

type HealthDetails = Awaited<ReturnType<typeof healthService.details>>;
type Check = NonNullable<HealthDetails["health"]>["checks"][number];
type Metrics = NonNullable<HealthDetails["metrics"]>;

export function ServerChecks() {
  const health = useQuery(healthDetailsQuery());
  return (
    <Card heading="Server checks">
      <QueryContent query={health} label="server checks">
        {(data) => (
          <>
            {/* Instance checks show on each instance's own page */}
            <CheckList
              checks={(data.health?.checks ?? []).filter((c) => !c.name.startsWith("instance:"))}
            />
            {data.metrics && <ServerMetrics metrics={data.metrics} />}
          </>
        )}
      </QueryContent>
    </Card>
  );
}

const checkTone = (status: string) => (status === "ok" || status === "warn" ? status : "bad");

function CheckList({ checks }: { checks: Check[] }) {
  if (checks.length === 0)
    return <p className="text-sm text-subtle">No server checks were reported.</p>;
  return (
    <ul className="flex flex-col">
      {checks.map((c) => (
        <li
          key={c.name}
          className="grid grid-cols-[auto_max-content_minmax(0,1fr)] items-center gap-2.5 border-b border-edge py-2.25 text-body last:border-b-0"
        >
          <ToneDot tone={checkTone(c.status)} />
          <strong>{c.name}</strong>
          <span className="text-subtle text-xs">{c.detail}</span>
        </li>
      ))}
    </ul>
  );
}

const METRIC_LABELS: [keyof Metrics, string][] = [
  ["workerRestarts", "Automatic restarts"],
  ["taskSuccesses", "Tasks succeeded"],
  ["taskFailures", "Tasks failed"],
  ["sseConnections", "Live connections opened"],
];

function ServerMetrics({ metrics }: { metrics: Metrics }) {
  return (
    <dl className="mt-3 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4.5 gap-y-2 text-body">
      {METRIC_LABELS.map(([key, label]) => (
        <div key={key} className="contents">
          <dt className="text-subtle">{label}</dt>
          <dd className="wrap-anywhere">{metrics[key]}</dd>
        </div>
      ))}
    </dl>
  );
}
