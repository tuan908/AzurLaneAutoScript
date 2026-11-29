import type { InstanceStatus } from "@/api/client";
import { useNow } from "@/shared/hooks/use-now";
import { Banner } from "@/shared/ui/banner";
import { Button } from "@/shared/ui/button";
import { untilNextRun } from "@/shared/utils/time";

import { useDashboardRoute, type Tab } from "./navigation";

type BannerInfo = {
  tone: "bad" | "warn";
  title: string;
  body: string;
  links?: Tab[];
  // false for a banner whose text changes every second, which a live region would repeat
  announce?: boolean;
};

const LINK_LABELS: Partial<Record<Tab, string>> = {
  logs: "Open logs",
  health: "Recovery settings",
};

// When the worker restarts on its own after a crash, or null when it won't
function nextRetryOf(status: InstanceStatus) {
  const h = status.health;
  return h?.state === "crashed" && !h.recovery.gaveUp ? h.recovery.nextAttemptAt : null;
}

// The one banner for what went wrong with the worker, the most urgent first
function problemBanner(status: InstanceStatus, retryIn: string | null): BannerInfo | null {
  const h = status.health;
  if (h?.state === "human_takeover")
    return {
      tone: "bad",
      title: "Alas needs you",
      body: "It stopped and asked for a person (for example no emulator matches the serial in Settings, or too many tasks failed within an hour). Check the log, fix the cause, then start it again.",
      links: ["logs"],
    };
  if (h?.recovery.gaveUp)
    return {
      tone: "bad",
      title: "Automatic recovery gave up",
      body: "Too many restarts within an hour. Start it manually once the cause is fixed.",
      links: ["logs", "health"],
    };
  if (h?.state === "waiting_retry")
    return {
      tone: "warn",
      title: "Waiting for the game",
      body: `The game could not log in, probably maintenance or an update. ${retryIn ? `Alas checks again ${retryIn}.` : "Turn on automatic restart to check again hourly."}`,
      links: ["logs"],
      announce: false,
    };
  if (h && retryIn)
    return {
      tone: "warn",
      title: "Crashed — restarting automatically",
      body: `Next attempt ${retryIn}. ${h.detail}`,
      announce: false,
    };
  if (h?.state === "stalled")
    return {
      tone: "warn",
      title: "Task looks stalled",
      body: h.detail,
      links: ["logs", "health"],
    };
  if (status.state === "failed" && status.lastError)
    return {
      tone: "bad",
      title: "Worker stopped on an error",
      body: status.lastError,
      links: ["logs"],
    };
  return null;
}

export function workspaceBanners(
  status: InstanceStatus,
  commandError: Error | null,
  retryIn: string | null,
): BannerInfo[] {
  const banners: (BannerInfo | null)[] = [
    commandError && { tone: "bad", title: "Command failed", body: commandError.message },
    status.unmanaged
      ? {
          tone: "warn",
          title: "Started outside this server",
          body: "This worker was found running from an earlier server. It is shown here but cannot be controlled until it exits.",
        }
      : null,
    problemBanner(status, retryIn),
  ];
  return banners.filter((b) => b !== null);
}

export function WorkspaceBanners({
  status,
  commandError,
}: {
  status: InstanceStatus;
  commandError: Error | null;
}) {
  const nextRetry = nextRetryOf(status);
  const now = useNow(nextRetry ? 1000 : null);
  const banners = workspaceBanners(status, commandError, nextRetry && untilNextRun(nextRetry, now));
  return (
    <>
      {/* Says once that recovery is scheduled; the banner's countdown stays quiet */}
      <span className="sr-only" role="status">
        {nextRetry ? "Worker crashed. Automatic recovery is scheduled." : ""}
      </span>
      {banners.map((b) => (
        <Banner
          key={b.title}
          tone={b.tone}
          heading={b.title}
          announce={b.announce ?? true}
          action={b.links?.map((tab) => (
            <TabButton key={tab} instanceId={status.id} tab={tab} />
          ))}
        >
          {b.body}
        </Banner>
      ))}
    </>
  );
}

function TabButton({ instanceId, tab }: { instanceId: string; tab: Tab }) {
  const { go } = useDashboardRoute();
  return (
    <Button size="small" onClick={() => go(instanceId, tab)}>
      {LINK_LABELS[tab]}
    </Button>
  );
}
