import { useSyncExternalStore } from "react";

import { httpMetrics, type RouteMetrics } from "@/api/client";
import { Card } from "@/shared/ui/card";
import { toneDot } from "@/shared/ui/status-badge";

const ms = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`;

function tone(route: RouteMetrics) {
  if (route.failures === 0) return route.retries ? "warn" : "ok";
  return route.failures * 2 >= route.calls - route.cancelled ? "bad" : "warn";
}

/** What this browser saw of the API since the page loaded: calls, failures, retries, latency. */
export function ApiMetrics() {
  const routes = useSyncExternalStore(httpMetrics.subscribe, httpMetrics.getSnapshot);
  return (
    <Card heading="Dashboard API">
      {routes.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-body [&_td]:border-b [&_td]:border-edge [&_td]:py-1.75 [&_td]:pr-3 [&_th]:pb-1.5 [&_th]:pr-3 [&_th]:text-left [&_th]:text-xs [&_th]:font-medium [&_th]:text-subtle [&_tr:last-child_td]:border-b-0 [&_.num]:text-right [&_.num]:whitespace-nowrap [&_.num]:tabular-nums">
            <thead>
              <tr>
                <th scope="col">Request</th>
                <th scope="col" className="num">
                  Calls
                </th>
                <th scope="col" className="num">
                  Failed
                </th>
                <th scope="col" className="num">
                  Retries
                </th>
                <th scope="col" className="num">
                  p95
                </th>
              </tr>
            </thead>
            <tbody>
              {routes.map((route) => (
                <tr key={route.name}>
                  <td className="max-w-0 w-full">
                    <span className="flex items-center gap-2">
                      <span
                        className={`inline-block size-2 shrink-0 rounded-full ${toneDot(tone(route))}`}
                      />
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
                  <td className="num">{route.calls}</td>
                  <td className="num">{route.failures}</td>
                  <td className="num">{route.retries}</td>
                  <td className="num">{ms(route.p95Ms)}</td>
                </tr>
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
