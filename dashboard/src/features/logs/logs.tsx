import { getRouteApi } from "@tanstack/react-router";
import { useMemo } from "react";

import type { LogLine } from "@/api/client";
import { useUrlState } from "@/shared/hooks/use-url-state";

import { lineSeverities, type Severity } from "./log-severity";
import { useLogs } from "./log-store";
import { LogViewer } from "./log-viewer";
import type { LogsSearch } from "./search";

const route = getRouteApi("/$instanceId/logs");

function useFilteredLines(lines: readonly LogLine[], filter: string, level: LogsSearch["level"]) {
  const severities = useMemo(() => lineSeverities(lines), [lines]);
  const visible = useMemo(() => {
    const text = filter.trim().toLowerCase();
    const shows = (severity: Severity) =>
      level === "all" || (level === "error" ? severity === "error" : severity !== "");
    return lines.filter(
      (line) =>
        (!text || line.text.toLowerCase().includes(text)) && shows(severities.get(line.seq) ?? ""),
    );
  }, [lines, severities, filter, level]);
  return { severities, visible };
}

export function Logs() {
  const { instanceId } = route.useParams();
  const { filter, level } = route.useSearch();
  const navigate = route.useNavigate();
  const lines = useLogs(instanceId);
  const setSearch = (patch: Partial<LogsSearch>) =>
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });
  const [filterText, setFilterText] = useUrlState(filter, (next) => setSearch({ filter: next }));
  const { severities, visible } = useFilteredLines(lines, filterText, level);

  return (
    <LogViewer lines={visible} severities={severities} total={lines.length}>
      <LogViewer.Toolbar>
        <LogViewer.Filter value={filterText} onChange={setFilterText} />
        <LogViewer.Level value={level} onChange={(next) => setSearch({ level: next })} />
        <LogViewer.FollowToggle />
        <LogViewer.Export fileName={`${instanceId}-log.txt`} />
        <LogViewer.LineCount />
      </LogViewer.Toolbar>
      <LogViewer.Body>
        <LogViewer.Lines />
        <LogViewer.JumpToLatest />
      </LogViewer.Body>
    </LogViewer>
  );
}
