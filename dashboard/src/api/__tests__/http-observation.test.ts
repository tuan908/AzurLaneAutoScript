import { describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { HttpClient } from "../http-client";
import {
  ConsoleObservationHandler,
  HttpMetrics,
  type HttpObservation,
  type ObservationHandler,
} from "../http-observation";

const Ok = z.object({ ok: z.boolean() });

function observed(send: typeof fetch, ...handlers: ObservationHandler[]) {
  const builder = HttpClient.builder().baseUrl("/api").fetch(send);
  for (const handler of handlers) builder.observationHandler(handler);
  return builder.build();
}

function recorder() {
  const stops: HttpObservation[] = [];
  return { stops, handler: { onStop: (o: HttpObservation) => void stops.push({ ...o }) } };
}

describe("observations", () => {
  it("names calls by their URI template and records status and outcome", async () => {
    const { stops, handler } = recorder();
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: 1 }))
      .mockResolvedValueOnce(new Response("", { status: 404 }))
      .mockRejectedValueOnce(new TypeError("offline"));
    const http = observed(send, handler);

    await http.get().uri("/instances/{id}", "a").retrieve().body(Ok);
    await http
      .get()
      .uri("/instances/{id}", "b")
      .retrieve()
      .body(Ok)
      .catch(() => undefined);
    await http
      .get()
      .uri((u) => u.path("/logs/{id}").queryParam("after", 1).build("c"))
      .retrieve()
      .body(Ok)
      .catch(() => undefined);
    await http
      .post()
      .uri("/x")
      .retrieve()
      .toBodilessEntity()
      .catch(() => undefined);

    expect(
      stops.map(({ name, uri, status, outcome, error }) => ({ name, uri, status, outcome, error })),
    ).toEqual([
      {
        name: "GET /instances/{id}",
        uri: "/api/instances/a",
        status: 200,
        outcome: "success",
        error: undefined,
      },
      {
        name: "GET /instances/{id}",
        uri: "/api/instances/b",
        status: 200,
        outcome: "success",
        error: "invalid_response",
      },
      {
        name: "GET /logs/{id}",
        uri: "/api/logs/c?after=1",
        status: 404,
        outcome: "client_error",
        error: "http_error",
      },
      {
        name: "POST /x",
        uri: "/api/x",
        status: undefined,
        outcome: "network_error",
        error: "TypeError",
      },
    ]);
    expect(stops.every((o) => (o.durationMs ?? -1) >= 0)).toBe(true);
  });

  it("marks aborted calls as cancelled, and survives a handler that throws", async () => {
    const { stops, handler } = recorder();
    const caller = new AbortController();
    caller.abort();
    const send = vi.fn<typeof fetch>().mockRejectedValue(new DOMException("aborted", "AbortError"));
    const broken = {
      onStop: () => {
        throw new Error("observer bug");
      },
    };
    const call = observed(send, broken, handler)
      .get()
      .uri("/x")
      .signal(caller.signal)
      .retrieve()
      .body(Ok);

    await expect(call).rejects.toMatchObject({ name: "AbortError" });
    expect(stops[0]?.outcome).toBe("cancelled");
  });

  it("aggregates per route, leaving cancellations out of failures and latency", () => {
    const metrics = new HttpMetrics();
    const listener = vi.fn();
    metrics.subscribe(listener);
    const stop = (o: Partial<HttpObservation>) =>
      metrics.onStop({
        name: "GET /x",
        method: "GET",
        uri: "/x",
        uriTemplate: "/x",
        startTime: 0,
        retries: 0,
        ...o,
      });
    for (const durationMs of [10, 20, 30, 40])
      stop({ durationMs, status: 200, outcome: "success" });
    stop({
      durationMs: 500,
      status: 503,
      outcome: "server_error",
      error: "http_error",
      retries: 2,
      requestId: "r1",
    });
    stop({ durationMs: 9999, outcome: "cancelled", error: "AbortError" });

    const snapshot = metrics.getSnapshot();
    expect(snapshot).toBe(metrics.getSnapshot());
    expect(snapshot).toEqual([
      expect.objectContaining({
        name: "GET /x",
        calls: 6,
        failures: 1,
        cancelled: 1,
        retries: 2,
        p50Ms: 30,
        p95Ms: 500,
        maxMs: 500,
        lastError: "http_error",
        lastErrorRequestId: "r1",
      }),
    ]);
    expect(listener).toHaveBeenCalledTimes(6);
  });

  it("logs failures as warnings and the rest only when verbose", () => {
    const sink = { debug: vi.fn(), warn: vi.fn() };
    const base = {
      method: "GET",
      uri: "/x",
      uriTemplate: "/x",
      name: "GET /x",
      startTime: 0,
    } as const;
    const quiet = new ConsoleObservationHandler(false, sink);
    quiet.onStop({ ...base, retries: 0, status: 200, outcome: "success", durationMs: 4 });
    quiet.onStop({
      ...base,
      retries: 1,
      status: 503,
      outcome: "server_error",
      error: "http_error",
      durationMs: 12,
    });
    quiet.onStop({ ...base, retries: 0, outcome: "cancelled", error: "AbortError", durationMs: 1 });
    expect(sink.debug).not.toHaveBeenCalled();
    expect(sink.warn.mock.calls).toEqual([["[http] GET /x → 503 in 12 ms, 1 retry (http_error)"]]);

    quiet.onStop({
      ...base,
      retries: 0,
      status: 500,
      outcome: "server_error",
      requestId: "9f3a",
      durationMs: 7,
    });
    expect(sink.warn.mock.calls.at(-1)).toEqual(["[http] 9f3a GET /x → 500 in 7 ms"]);

    new ConsoleObservationHandler(true, sink).onStop({
      ...base,
      retries: 0,
      status: 200,
      outcome: "success",
      durationMs: 4,
    });
    expect(sink.debug.mock.calls).toEqual([["[http] GET /x → 200 in 4 ms"]]);
  });
});
