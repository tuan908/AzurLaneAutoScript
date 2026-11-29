import { useQuery } from "@tanstack/react-query";

import type { InstanceStatus } from "@/api/client";
import { useNow } from "@/shared/hooks/use-now";
import { Metric } from "@/shared/ui/metric";
import { formatDuration } from "@/shared/utils/time";

import { useWorkspaceStatus } from "../instances/workspace";
import { ApiMetrics } from "./api-metrics";
import { recoveryQuery } from "./queries";
import { RecoveryControls } from "./recovery-controls";
import { RecoveryHistory } from "./recovery-history";
import { ServerChecks } from "./server-checks";

type Health = NonNullable<InstanceStatus["health"]>;

const HEALTH_LABEL: Record<string, string> = {
  ok: "healthy",
  idle: "idle",
  stopped: "stopped",
  stalled: "stalled",
  crashed: "crashed",
  human_takeover: "needs you",
  waiting_retry: "waiting for the game",
  unmanaged: "unmanaged",
};

export function HealthPanel() {
  const status = useWorkspaceStatus();
  return (
    <>
      <HealthMetrics health={status.health} />
      {status.health?.detail && <p className="text-subtle text-xs">{status.health.detail}</p>}
      <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))]">
        <RecoveryControls status={status} />
        <ServerChecks />
        <ApiMetrics />
      </div>
      <RecoveryHistory instanceId={status.id} />
    </>
  );
}

// "—" stands for health the server has not reported yet
function HealthMetrics({ health }: { health: Health | null | undefined }) {
  const limit = useQuery(recoveryQuery()).data?.policy.maxRestartsPerHour;
  const recovery = health?.recovery;
  return (
    <dl className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(150px,1fr))] max-phone:grid-cols-2">
      <Metric label="Health">{health ? (HEALTH_LABEL[health.state] ?? health.state) : "—"}</Metric>
      <Metric label="Restarts last hour">
        {recovery ? recovery.restartsLastHour : "—"}
        {limit !== undefined && <small> / {limit}</small>}
      </Metric>
      <Metric label="Next recovery">{recovery ? <NextRecovery recovery={recovery} /> : "—"}</Metric>
    </dl>
  );
}

function NextRecovery({ recovery }: { recovery: Health["recovery"] }) {
  if (recovery.gaveUp) return <span className="text-bad">Gave up</span>;
  if (!recovery.nextAttemptAt) return "None";
  return (
    <>
      <Countdown to={recovery.nextAttemptAt} /> <small>{recovery.pendingReason}</small>
    </>
  );
}

// Its own component, so only the countdown renders every second
function Countdown({ to }: { to: string }) {
  const now = useNow();
  return formatDuration((Date.parse(to) - now) / 1000);
}
