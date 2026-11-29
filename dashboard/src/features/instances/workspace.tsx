import { Link } from "@tanstack/react-router";
import { createContext, use, type ReactNode } from "react";

import { type InstanceStatus } from "@/api/client";
import { useNow } from "@/shared/hooks/use-now";
import { Button } from "@/shared/ui/button";
import { Icon } from "@/shared/ui/icon";
import { StatusBadge } from "@/shared/ui/status-badge";

import { TAB_LABELS, tabPath, TABS } from "./navigation";
import { healthTone, statusLine } from "./status";
import { useWorkerControls } from "./use-instance-command";
import { WorkspaceBanners } from "./workspace-banners";

const WorkspaceStatus = createContext<InstanceStatus | null>(null);

export function useWorkspaceStatus() {
  const status = use(WorkspaceStatus);
  if (!status) throw new Error("This view requires a profile");
  return status;
}

// A profile's page: its header and tabs, then the open tab, which reads the profile from
// useWorkspaceStatus
export function Workspace({ status, children }: { status: InstanceStatus; children: ReactNode }) {
  const worker = useWorkerControls(status);
  return (
    <WorkspaceStatus value={status}>
      <div className="sticky top-0 z-5 border-b border-edge bg-canvas/80 px-4 pt-4.5 backdrop-blur-xl backdrop-saturate-150 rail:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <Title />
          <WorkerStatusLine />
          <WorkerButtons {...worker} />
        </div>
        <ProfileTabs />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-4 px-4 pt-5 pb-10 rail:px-6 has-data-fill-height:min-h-0 has-data-fill-height:pb-4">
        <WorkspaceBanners status={status} commandError={worker.command.error} />
        {children}
      </div>
    </WorkspaceStatus>
  );
}

function Title() {
  const status = useWorkspaceStatus();
  const tone = healthTone(status);
  return (
    <>
      <h2 className="min-w-0 text-2xl font-bold tracking-tight wrap-anywhere">{status.id}</h2>
      <StatusBadge tone={tone.tone} size="large" live={status.state === "running"}>
        {tone.label}
      </StatusBadge>
    </>
  );
}

function WorkerStatusLine() {
  const status = useWorkspaceStatus();
  const now = useNow(status.state === "stopped" && status.stoppedAt ? 1000 : null);
  return <span className="text-body text-subtle">{statusLine(status, now)}</span>;
}

const WORKER_BUTTONS = {
  start: { label: "Start", icon: "play", variant: "primary" },
  stop: { label: "Stop", icon: "stop", variant: "danger" },
  restart: { label: "Restart", icon: "restart", variant: "outline" },
} as const;

// Stop while the worker runs, Start while it doesn't; Restart either way
function WorkerButtons({ command, busy, alive }: ReturnType<typeof useWorkerControls>) {
  const actions = [alive ? "stop" : "start", "restart"] as const;
  return (
    <div className="ml-auto flex gap-2 max-phone:w-full max-phone:flex-wrap max-phone:[&_button]:flex-1">
      {actions.map((action) => {
        const { label, icon, variant } = WORKER_BUTTONS[action];
        return (
          <Button
            key={action}
            variant={variant}
            disabled={busy}
            data-agent-confirm={`${label} this automation worker`}
            onClick={() => command.mutate(action)}
          >
            <Icon name={icon} />
            {label}
          </Button>
        );
      })}
    </div>
  );
}

function ProfileTabs() {
  const { id } = useWorkspaceStatus();
  return (
    <nav
      aria-label="Profile views"
      className="my-3.5 flex w-fit max-w-full gap-0.5 overflow-x-auto rounded-[9px] bg-fill p-0.5 scrollbar-none"
    >
      {TABS.map((name) => (
        <Link
          key={name}
          to={tabPath(name)}
          params={{ instanceId: id }}
          search={{}}
          className="inline-flex h-7 shrink-0 items-center rounded-[7px] px-3.5 text-body font-medium whitespace-nowrap text-secondary no-underline transition-colors hover:text-ink aria-[current=page]:bg-raised aria-[current=page]:text-ink aria-[current=page]:shadow-raised"
        >
          {TAB_LABELS[name]}
        </Link>
      ))}
    </nav>
  );
}
