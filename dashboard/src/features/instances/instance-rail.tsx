import { Button as SdkButton } from "@ui-sdk/react/button";
import { lazy, Suspense, useRef, useState } from "react";

import type { InstanceStatus } from "@/api/client";
import { useNow } from "@/shared/hooks/use-now";
import { Button } from "@/shared/ui/button";
import { Icon } from "@/shared/ui/icon";
import { SectionLabel } from "@/shared/ui/section-label";
import { ToneDot } from "@/shared/ui/status-badge";

import { attentionFlag, healthTone, statusLine } from "./status";

const ProfileDialog = lazy(() => import("./profile-dialog"));

export function InstanceRail({
  instances,
  selected,
  onSelect,
  onCreate,
}: {
  instances: InstanceStatus[];
  selected: string | null;
  onSelect: (id: string) => void;
  onCreate: (id: string) => void;
}) {
  // "Stopped 5m ago" lines are the only ones that change with time
  const now = useNow(
    instances.some((instance) => instance.state === "stopped" && instance.stoppedAt)
      ? 15_000
      : null,
  );
  return (
    <nav
      className="flex min-h-0 gap-1.5 overflow-x-auto border-b border-edge bg-panel-2 px-3 py-3.5 rail:flex-col rail:overflow-y-auto rail:border-r rail:border-b-0"
      aria-label="Instances"
    >
      <div className="hidden items-center justify-between px-1 pb-1 rail:flex">
        <SectionLabel>Instances</SectionLabel>
        <span className="text-subtle text-xs">{instances.length}</span>
      </div>
      {instances.map((instance) => (
        <InstanceButton
          key={instance.id}
          instance={instance}
          now={now}
          current={instance.id === selected}
          onSelect={() => onSelect(instance.id)}
        />
      ))}
      <NewProfile instances={instances} onCreate={onCreate} />
    </nav>
  );
}

function InstanceButton({
  instance,
  now,
  current,
  onSelect,
}: {
  instance: InstanceStatus;
  now: number;
  current: boolean;
  onSelect: () => void;
}) {
  const tone = healthTone(instance);
  const flag = attentionFlag(instance);
  return (
    <SdkButton
      className="grid h-auto min-h-16 w-full min-w-50 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 rounded-alas border border-transparent bg-transparent px-3 py-2.5 text-left transition-colors hover:bg-fill aria-current:bg-panel aria-current:shadow-raised rail:min-w-0"
      onClick={onSelect}
      aria-current={current ? "true" : undefined}
    >
      <ToneDot tone={tone.tone} />
      <span className="min-w-0 truncate font-semibold">{instance.id}</span>
      <span
        className={`text-micro font-semibold ${tone.tone === "bad" ? "text-bad" : "text-warn"}`}
      >
        {flag}
      </span>
      <span className="col-start-2 -col-end-1 truncate text-xs text-subtle">
        {statusLine(instance, now)}
      </span>
    </SdkButton>
  );
}

// The button and the dialog it opens; focus returns to the button when the dialog closes
function NewProfile({
  instances,
  onCreate,
}: {
  instances: InstanceStatus[];
  onCreate: (id: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setCreating(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  return (
    <>
      <Button
        ref={trigger}
        className="min-w-32.5 text-secondary rail:mt-1.5"
        onClick={() => setCreating(true)}
      >
        <Icon name="plus" />
        New profile
      </Button>
      {creating && (
        <Suspense fallback={<span role="status">Loading profile editor…</span>}>
          <ProfileDialog instances={instances} onClose={close} onCreate={onCreate} />
        </Suspense>
      )}
    </>
  );
}
