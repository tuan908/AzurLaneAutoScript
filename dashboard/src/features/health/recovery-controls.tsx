import { useMutation, useQuery } from "@tanstack/react-query";

import {
  recoveryService,
  type InstancePolicy,
  type InstanceStatus,
  type PolicyUpdate,
} from "@/api/client";
import { queryKeys } from "@/api/query-keys";
import { MAX_RESTARTS_PER_HOUR, MAX_STALL_MINUTES } from "@/api/schemas";
import { Banner } from "@/shared/ui/banner";
import { Card } from "@/shared/ui/card";

import { MaxRestartsInput, StallMinutesInput } from "./policy-input";
import { NumberOption, SwitchOption } from "./policy-option";
import { recoveryQuery } from "./queries";

export function RecoveryControls({ status }: { status: InstanceStatus }) {
  const recovery = useQuery(recoveryQuery());
  const policy = status.health?.recovery.policy;
  const global = recovery.data?.policy;

  const update = useMutation({
    meta: { invalidates: [queryKeys.recovery, queryKeys.instances] },
    mutationFn: (changes: Partial<InstancePolicy>) =>
      recoveryService.updatePolicy({ instances: { [status.id]: changes } }),
  });
  const updateGlobal = useMutation({
    meta: { invalidates: [queryKeys.recovery] },
    mutationFn: (changes: PolicyUpdate) => recoveryService.updatePolicy(changes),
  });
  const error = update.error ?? updateGlobal.error;

  return (
    <Card heading={<>Recovery for {status.id}</>}>
      {policy ? (
        <>
          <SwitchOption
            label="Restart when the worker crashes"
            description="Never after a deliberate stop, a normal finish, an update or a human-takeover request"
            checked={policy.autoRestart}
            disabled={update.isPending}
            onChange={(autoRestart) => update.mutate({ autoRestart })}
          />
          <SwitchOption
            label="Restart when a task stalls"
            description="A task is running but nothing was logged for the stall time"
            checked={policy.restartOnStall}
            disabled={update.isPending}
            onChange={(restartOnStall) => update.mutate({ restartOnStall })}
          />
          <NumberOption
            label="Stall time (minutes)"
            description="0 turns stall detection off"
            value={policy.stallMinutes}
            max={MAX_STALL_MINUTES}
            schema={StallMinutesInput}
            disabled={update.isPending}
            onCommit={(stallMinutes) => update.mutate({ stallMinutes })}
          />
        </>
      ) : (
        <p role="status" className="text-sm text-subtle">
          Waiting for instance health data…
        </p>
      )}
      {global && (
        <NumberOption
          label="Restarts per hour, all instances"
          description={`Waits ${global.backoffSeconds.join("s, ")}s between attempts, then gives up`}
          value={global.maxRestartsPerHour}
          max={MAX_RESTARTS_PER_HOUR}
          schema={MaxRestartsInput}
          disabled={updateGlobal.isPending || recovery.isError}
          onCommit={(maxRestartsPerHour) => updateGlobal.mutate({ maxRestartsPerHour })}
        />
      )}
      {error && <Banner tone="bad">{error.message}</Banner>}
    </Card>
  );
}
