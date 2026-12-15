import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { CommandPalette } from "@/features/command-palette/command-palette";
import { healthQuery } from "@/features/health/queries";
import { useConnection, useConnectionError, type Connection } from "@/features/live-updates/events";
import { LANGS, LangSchema, saveLang, useLang } from "@/features/settings/lang";
import { Chip } from "@/shared/ui/chip";
import { Select } from "@/shared/ui/select";
import type { Theme } from "@/shared/utils/theme";
import { formatDuration } from "@/shared/utils/time";

import { Brand } from "./brand";
import { ThemeSwitch } from "./theme-switch";

export function TopBar({ theme, onTheme }: { theme: Theme; onTheme: (t: Theme) => void }) {
  return (
    <header className="col-span-full flex min-h-13 flex-wrap items-center gap-4 border-b border-edge bg-panel/75 backdrop-blur-xl backdrop-saturate-150 px-4 py-2.5 max-phone:p-3">
      <Brand />
      <div className="flex flex-wrap items-center gap-2 rail:ml-auto max-phone:gap-1.5">
        <Link
          to="/tools/gameopt"
          activeOptions={{ exact: true }}
          className="inline-flex min-h-8 items-center rounded-alas-sm px-2 text-sm font-medium text-secondary hover:bg-fill [&[aria-current=page]]:bg-fill [&[aria-current=page]]:text-ink"
        >
          GameOpt
        </Link>
        <CommandPalette theme={theme} onTheme={onTheme} />
        <ConnectionChip />
        <ServerSummary />
        <LanguageSelect />
        <ThemeSwitch theme={theme} onTheme={onTheme} />
      </div>
    </header>
  );
}

const CONNECTION: Record<Connection, { tone: "ok" | "warn" | "bad"; label: string }> = {
  open: { tone: "ok", label: "Live" },
  connecting: { tone: "warn", label: "Connecting" },
  closed: { tone: "bad", label: "Reconnecting" },
};

function ConnectionChip() {
  const connection = useConnection();
  const error = useConnectionError();
  const { tone, label } = CONNECTION[connection];
  return (
    <>
      <Chip tone={tone} title={error ?? "Live updates from the server"}>
        {label}
      </Chip>
      <span className="sr-only" role="status">
        {error
          ? "Live updates interrupted. Reconnecting."
          : connection === "open"
            ? "Live updates connected."
            : ""}
      </span>
    </>
  );
}

const HEALTH = {
  ok: { tone: "ok", label: "OK" },
  warn: { tone: "warn", label: "Warning" },
  fail: { tone: "bad", label: "Failing" },
} as const;

// The server's own health and counts; the last summary stays while a refresh fails
function ServerSummary() {
  const health = useQuery(healthQuery());
  const summary = health.data;
  const overall = summary?.health?.status;
  return (
    <>
      {overall && (
        <Chip tone={HEALTH[overall].tone}>
          Health <strong>{HEALTH[overall].label}</strong>
        </Chip>
      )}
      {health.isError && (
        <span className="text-xs text-warn" role="status">
          {summary ? "Server summary is stale" : "Server summary unavailable"}
        </span>
      )}
      {summary && (
        <>
          <Chip className="max-phone:hidden">
            <span>
              <strong>{summary.instances.running}</strong>/{summary.instances.total}
            </span>{" "}
            running
          </Chip>
          <Chip className="max-phone:hidden">
            Up <strong>{formatDuration(summary.uptimeSeconds)}</strong>
          </Chip>
        </>
      )}
    </>
  );
}

function LanguageSelect() {
  const lang = useLang();
  return (
    <Select
      className="min-h-7 w-24 min-w-0 rounded-full border-transparent bg-fill text-xs"
      label="Settings language"
      items={LANGS}
      value={lang}
      onValueChange={(next) => {
        const parsed = LangSchema.safeParse(next);
        if (parsed.success) saveLang(parsed.data);
      }}
    />
  );
}
