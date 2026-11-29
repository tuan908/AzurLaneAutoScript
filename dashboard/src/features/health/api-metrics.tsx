import { useSyncExternalStore, type ReactNode } from "react";

import { httpMetrics, type RouteMetrics } from "@/api/client";
import { Card } from "@/shared/ui/card";
import { ToneDot } from "@/shared/ui/status-badge";

const ms = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`;

function tone(route: RouteMetrics) {
  if (route.failures === 0) return route.retries ? "warn" : "ok";
  return route.failures * 2 >= route.calls - route.cancelled ? "bad" : "warn";
}

// The number columns, after the request's name
const COLUMNS: { label: string; value: (route: RouteMetrics) => ReactNode }[] = [
  { label: "Calls", value: (r) => r.calls },
  { label: "Failed", value: (r) => r.failures },
  { label: "Retries", value: (r) => r.retries },
  { label: "p95", value: (r) => ms(r.p95Ms) },
];
const NUM = "pr-3 text-right whitespace-nowrap tabular-nums";

/** What this browser saw of the API since the page loaded: calls, failures, retries, latency. */
export function ApiMetrics() {
  const routes = useSyncExternalStore(httpMetrics.subscribe, httpMetrics.getSnapshot);
  return (
    <Card heading="Dashboard API">
      {routes.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-body [&_td]:border-b [&_td]:border-edge [&_td]:py-1.75 [&_tr:last-child_td]:border-b-0 [&_th]:pb-1.5 [&_th]:text-xs [&_th]:font-medium [&_th]:text-subtle">
            <thead>
              <tr>
                <th scope="col" className="pr-3 text-left">
                  Request
                </th>
                {COLUMNS.map((c) => (
                  <th key={c.label} scope="col" className={NUM}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {routes.map((route) => (
                <RouteRow key={route.name} route={route} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-subtle">No requests yet.</p>
      )}
    </Card>
  );
}

function RouteRow({ route }: { route: RouteMetrics }) {
  return (
    <tr>
      <td className="max-w-0 w-full pr-3">
        <span className="flex items-center gap-2">
          <ToneDot tone={tone(route)} />
          <code className="truncate">{route.name}</code>
        </span>
        {route.lastError && (
          <small className="block truncate pl-4 text-xs text-subtle">
            last error: {route.lastError}
            {route.lastErrorRequestId && (
              <>
                {" "}
                · request <code>{route.lastErrorRequestId}</code>
              </>
            )}
          </small>
        )}
      </td>
      {COLUMNS.map((c) => (
        <td key={c.label} className={NUM}>
          {c.value(route)}
        </td>
      ))}
    </tr>
  );
}
