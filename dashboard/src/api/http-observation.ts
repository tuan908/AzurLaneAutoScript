// Observations of HttpClient calls, after Spring's ObservationRegistry: the client starts one
// per call and stops it when the call settles (body decoded and validated, or failed), then
// hands it to every registered ObservationHandler.
//
//   HttpClient.builder().observationHandler(metrics).observationHandler(new PerformanceObservationHandler())
//
// Handlers must be cheap; one that throws is ignored so observing can never fail a call.
import type { HttpMethod, HttpRequest } from "./http-client";

/** Request attribute holding the call's live observation (read by RetryInterceptor). */
export const OBSERVATION = "http.observation";

export type HttpOutcome =
  | "success"
  | "redirection"
  | "client_error"
  | "server_error"
  | "timeout"
  | "network_error"
  | "cancelled"
  | "unknown";

export interface HttpObservation {
  /** `METHOD /path/{template}`: low cardinality, safe as a metric key. */
  readonly name: string;
  readonly method: HttpMethod;
  readonly uriTemplate: string;
  readonly uri: string;
  /** performance.now() at the start. */
  readonly startTime: number;
  /** Extra attempts made by RetryInterceptor. */
  retries: number;
  /** The X-Request-Id sent (RequestIdInterceptor), as alasd logs it. */
  requestId?: string;
  status?: number;
  outcome?: HttpOutcome;
  /** ApiError code (`conflict`, `invalid_response`, …) or the error's name. */
  error?: string;
  durationMs?: number;
}

export interface ObservationHandler {
  onStart?(observation: Readonly<HttpObservation>): void;
  onStop(observation: Readonly<HttpObservation>): void;
}

export function observationOf(request: HttpRequest): HttpObservation | undefined {
  return request.attributes[OBSERVATION] as HttpObservation | undefined;
}

function outcomeOfStatus(status: number): HttpOutcome {
  if (status < 300) return "success";
  if (status < 400) return "redirection";
  return status < 500 ? "client_error" : "server_error";
}

function outcomeOfError(error: unknown, signal: AbortSignal | undefined): HttpOutcome {
  if (error instanceof DOMException && error.name === "TimeoutError") return "timeout";
  if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError"))
    return "cancelled";
  if (error instanceof TypeError) return "network_error";
  return "unknown";
}

function errorName(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
    const name = (error as { name?: unknown }).name;
    if (typeof name === "string") return name;
  }
  return "Error";
}

function notify(handlers: readonly ObservationHandler[], call: (h: ObservationHandler) => void) {
  for (const handler of handlers) {
    try {
      call(handler);
    } catch {
      /* an observer must never fail the call */
    }
  }
}

/** @internal Used by HttpClient. */
export class ObservationScope {
  readonly observation: HttpObservation;
  private stopped = false;

  constructor(
    private readonly handlers: readonly ObservationHandler[],
    method: HttpMethod,
    uri: string,
    uriTemplate: string,
  ) {
    this.observation = {
      name: `${method} ${uriTemplate || uri}`,
      method,
      uri,
      uriTemplate,
      startTime: performance.now(),
      retries: 0,
    };
    notify(handlers, (h) => h.onStart?.(this.observation));
  }

  /** Records the response status; a later error still overrides the outcome. */
  response(response: Response) {
    this.observation.status = response.status;
    this.observation.outcome = outcomeOfStatus(response.status);
  }

  stop(error?: unknown, signal?: AbortSignal) {
    if (this.stopped) return;
    this.stopped = true;
    const o = this.observation;
    if (error !== undefined) {
      o.error = errorName(error);
      if (o.status === undefined) o.outcome = outcomeOfError(error, signal);
    }
    o.outcome ??= "unknown";
    o.durationMs = performance.now() - o.startTime;
    notify(this.handlers, (h) => h.onStop(o));
  }
}

// ------------------------------------------------------------------ handlers

export interface RouteMetrics {
  readonly name: string;
  readonly calls: number;
  /** Settled calls that did not succeed; cancellations are not failures. */
  readonly failures: number;
  readonly cancelled: number;
  readonly retries: number;
  /** Over the last `window` settled, non-cancelled calls. */
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly lastStatus?: number;
  readonly lastError?: string;
  /** Request ID of the last failure: search the alasd log for it. */
  readonly lastErrorRequestId?: string;
  readonly lastAt: number;
}

interface RouteState {
  calls: number;
  failures: number;
  cancelled: number;
  retries: number;
  durations: number[];
  lastStatus?: number;
  lastError?: string;
  lastErrorRequestId?: string;
  lastAt: number;
}

const percentile = (sorted: readonly number[], p: number) =>
  sorted.length ? (sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0) : 0;

/**
 * In-memory metrics per route, for the dashboard itself. Works as an external store:
 * `subscribe` and `getSnapshot` plug straight into useSyncExternalStore.
 */
export class HttpMetrics implements ObservationHandler {
  private readonly routes = new Map<string, RouteState>();
  private readonly listeners = new Set<() => void>();
  private snapshot: readonly RouteMetrics[] = [];
  private dirty = false;

  constructor(private readonly window = 200) {}

  onStop(o: Readonly<HttpObservation>) {
    let route = this.routes.get(o.name);
    if (!route) {
      route = { calls: 0, failures: 0, cancelled: 0, retries: 0, durations: [], lastAt: 0 };
      this.routes.set(o.name, route);
    }
    route.calls++;
    route.retries += o.retries;
    route.lastAt = Date.now();
    if (o.status === undefined) delete route.lastStatus;
    else route.lastStatus = o.status;
    if (o.outcome === "cancelled") {
      route.cancelled++;
    } else {
      const failed =
        o.error !== undefined || (o.outcome !== "success" && o.outcome !== "redirection");
      if (failed) {
        route.failures++;
        route.lastError = o.error ?? o.outcome ?? "unknown";
        if (o.requestId === undefined) delete route.lastErrorRequestId;
        else route.lastErrorRequestId = o.requestId;
      }
      route.durations.push(o.durationMs ?? 0);
      if (route.durations.length > this.window) route.durations.shift();
    }
    this.dirty = true;
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Routes by name; the same array until the next observation. */
  getSnapshot = (): readonly RouteMetrics[] => {
    if (this.dirty) {
      this.dirty = false;
      this.snapshot = [...this.routes]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([name, r]) => {
          const sorted = r.durations.toSorted((a, b) => a - b);
          return {
            name,
            calls: r.calls,
            failures: r.failures,
            cancelled: r.cancelled,
            retries: r.retries,
            p50Ms: percentile(sorted, 0.5),
            p95Ms: percentile(sorted, 0.95),
            maxMs: sorted.at(-1) ?? 0,
            ...(r.lastStatus === undefined ? {} : { lastStatus: r.lastStatus }),
            ...(r.lastError === undefined ? {} : { lastError: r.lastError }),
            ...(r.lastErrorRequestId === undefined
              ? {}
              : { lastErrorRequestId: r.lastErrorRequestId }),
            lastAt: r.lastAt,
          };
        });
    }
    return this.snapshot;
  };

  reset() {
    this.routes.clear();
    this.dirty = true;
    for (const listener of this.listeners) listener();
  }
}

/** Adds a `performance.measure` per call, shown in the DevTools Performance panel. */
export class PerformanceObservationHandler implements ObservationHandler {
  onStop(o: Readonly<HttpObservation>) {
    if (typeof performance.measure !== "function") return;
    const name = `http ${o.name}`;
    performance.measure(name, {
      start: o.startTime,
      duration: o.durationMs ?? 0,
      detail: {
        devtools: {
          dataType: "track-entry",
          track: "HTTP",
          color: o.outcome === "success" ? "primary" : "error",
          properties: [
            ["uri", o.uri],
            ["status", String(o.status ?? "—")],
            ["outcome", o.outcome ?? "unknown"],
            ["retries", String(o.retries)],
            ["request id", o.requestId ?? "—"],
            ...(o.error ? [["error", o.error] as [string, string]] : []),
          ],
        },
      },
    });
    // DevTools records the entry as it is made; dropping it keeps the timeline buffer from
    // growing for as long as the dashboard stays open.
    performance.clearMeasures(name);
  }
}

/**
 * One console line per call: failures as warnings, the rest at debug level when `verbose`.
 * Cancellations are routine (queries abort on unmount) and only shown when verbose.
 */
export class ConsoleObservationHandler implements ObservationHandler {
  constructor(
    private readonly verbose = false,
    private readonly sink: Pick<Console, "debug" | "warn"> = console,
  ) {}

  onStop(o: Readonly<HttpObservation>) {
    const ms = Math.round(o.durationMs ?? 0);
    const retried = o.retries ? `, ${o.retries} retr${o.retries === 1 ? "y" : "ies"}` : "";
    // Same shape as alasd's access log line, so the two are easy to match by request ID.
    const id = o.requestId ? `${o.requestId} ` : "";
    const line = `[http] ${id}${o.method} ${o.uri} → ${o.status ?? o.outcome} in ${ms} ms${retried}`;
    const failed = o.outcome !== "cancelled" && (o.error !== undefined || o.outcome !== "success");
    if (failed) this.sink.warn(`${line}${o.error ? ` (${o.error})` : ""}`);
    else if (this.verbose) this.sink.debug(line);
  }
}
