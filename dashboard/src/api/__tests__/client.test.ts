import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  configService,
  eventService,
  healthService,
  httpMetrics,
  instanceService,
} from "../client";
import { instanceFixture } from "../test-fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  httpMetrics.reset();
});

const requestIds = (send: ReturnType<typeof vi.fn<typeof fetch>>) =>
  send.mock.calls.map(
    ([, init]) => (init?.headers as Record<string, string> | undefined)?.["X-Request-Id"],
  );

/**
 * The fetch calls without their signal and request ID, which differ every time: each call
 * gets a timeout signal of its own and a fresh ID, checked here for its shape.
 */
function sent(send: ReturnType<typeof vi.fn<typeof fetch>>) {
  for (const id of requestIds(send)) expect(id).toMatch(/^[0-9a-f]{16}$/);
  return send.mock.calls.map(([url, init]) => {
    const { signal: _signal, headers, ...rest } = init ?? {};
    const { "X-Request-Id": _id, ...others } = headers as Record<string, string>;
    return [url, { ...rest, headers: others }];
  });
}

const unavailable = () => new Response("", { status: 503 });

describe("dashboard HTTP services", () => {
  it("encodes paths and query parameters, and aborts with the caller's signal", async () => {
    const logChunk = { lines: [], lastSeq: 5 };
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json(logChunk));
    vi.stubGlobal("fetch", send);
    const caller = new AbortController();

    await expect(instanceService.logs("a/b", 5, 20, caller.signal)).resolves.toEqual(logChunk);
    expect(sent(send)).toEqual([
      ["/api/v1/instances/a%2Fb/logs?after=5&limit=20", { method: "GET", headers: {} }],
    ]);
    const signal = send.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    caller.abort();
    expect(signal?.aborted).toBe(true);
  });

  it("sends JSON for writes and leaves command requests bodyless", async () => {
    const instance = instanceFixture();
    const applied = { revision: "next", applied: { enabled: true } };
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(instance))
      .mockResolvedValueOnce(Response.json(instance))
      .mockResolvedValueOnce(Response.json(applied));
    vi.stubGlobal("fetch", send);
    const headers = { "Content-Type": "application/json" };

    await expect(instanceService.create(instance.id, null)).resolves.toEqual(instance);
    await expect(instanceService.command(instance.id, "start")).resolves.toEqual(instance);
    await expect(configService.update(instance.id, "previous", { enabled: true })).resolves.toEqual(
      applied,
    );
    expect(sent(send)).toEqual([
      [
        "/api/v1/instances",
        { method: "POST", headers, body: JSON.stringify({ id: instance.id, source: null }) },
      ],
      ["/api/v1/instances/alas/start", { method: "POST", headers: {} }],
      [
        "/api/v1/instances/alas/config",
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({ revision: "previous", changes: { enabled: true } }),
        },
      ],
    ]);
  });

  it("preserves API errors, non-JSON error statuses, and response validation", async () => {
    const conflict = { error: { code: "conflict", message: "Revision changed" } };
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(conflict, { status: 409 }))
      .mockResolvedValueOnce(new Response("Internal", { status: 500, statusText: "Broken" }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", send);

    await expect(configService.get("alas")).rejects.toEqual(
      new ApiError(409, "conflict", "Revision changed", conflict),
    );
    await expect(healthService.health()).rejects.toMatchObject({
      status: 500,
      code: "http_error",
      message: "Broken",
    });
    await expect(instanceService.list()).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("retries reads through a restart, never writes, and records it all", async () => {
    vi.useFakeTimers();
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(unavailable())
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ instances: [] }))
      .mockResolvedValueOnce(unavailable());
    vi.stubGlobal("fetch", send);

    const list = instanceService.list();
    await vi.runAllTimersAsync();
    await expect(list).resolves.toEqual([]);
    await expect(instanceService.command("alas", "stop")).rejects.toMatchObject({ status: 503 });
    expect(send).toHaveBeenCalledTimes(4);
    const [first, second, third, command] = requestIds(send);
    expect([second, third]).toEqual([first, first]);
    expect(command).not.toBe(first);
    expect(httpMetrics.getSnapshot()).toMatchObject([
      { name: "GET /instances", calls: 1, failures: 0, retries: 2, lastStatus: 200 },
      { name: "POST /instances/{id}/{action}", calls: 1, failures: 1, retries: 0, lastStatus: 503 },
    ]);
  });

  it("reads the current token on each request and hands off the raw event response", async () => {
    const response = new Response("Unavailable", { status: 503 });
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ instances: [] }))
      .mockResolvedValueOnce(response);
    vi.stubGlobal("fetch", send);
    vi.stubGlobal("sessionStorage", {
      getItem: vi.fn().mockReturnValueOnce("first").mockReturnValueOnce("second"),
    });
    const { signal } = new AbortController();

    await expect(instanceService.list()).resolves.toEqual([]);
    // Not retried and not read: the event stream decides what a 503 means.
    await expect(eventService.open(signal)).resolves.toBe(response);
    expect(response.bodyUsed).toBe(false);
    expect(sent(send)).toEqual([
      ["/api/v1/instances", { method: "GET", headers: { Authorization: "Bearer first" } }],
      ["/api/v1/events", { method: "GET", headers: { Authorization: "Bearer second" } }],
    ]);
  });
});
