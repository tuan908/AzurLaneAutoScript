import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, configService, eventService, healthService, instanceService } from "./client";
import { instanceFixture } from "./test-fixtures";

afterEach(() => vi.unstubAllGlobals());

describe("dashboard HTTP services", () => {
  it("preserves encoded paths, query parameters, and the caller's signal", async () => {
    const logChunk = { lines: [], lastSeq: 5 };
    const send = vi.fn().mockResolvedValue(Response.json(logChunk));
    vi.stubGlobal("fetch", send);
    const { signal } = new AbortController();

    await expect(instanceService.logs("a/b", 5, 20, signal)).resolves.toEqual(logChunk);
    expect(send).toHaveBeenCalledWith("/api/v1/instances/a%2Fb/logs?after=5&limit=20", {
      method: "GET",
      headers: {},
      signal,
    });
  });

  it("sends JSON for writes and leaves command requests bodyless", async () => {
    const instance = instanceFixture();
    const applied = { revision: "next", applied: { enabled: true } };
    const send = vi
      .fn()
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
    expect(send).toHaveBeenNthCalledWith(1, "/api/v1/instances", {
      method: "POST",
      headers,
      body: JSON.stringify({ id: instance.id, source: null }),
    });
    expect(send).toHaveBeenNthCalledWith(2, "/api/v1/instances/alas/start", {
      method: "POST",
      headers: {},
    });
    expect(send).toHaveBeenNthCalledWith(3, "/api/v1/instances/alas/config", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ revision: "previous", changes: { enabled: true } }),
    });
  });

  it("preserves API errors, non-JSON error statuses, and response validation", async () => {
    const conflict = { error: { code: "conflict", message: "Revision changed" } };
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json(conflict, { status: 409 }))
      .mockResolvedValueOnce(
        new Response("Service Unavailable", { status: 503, statusText: "Unavailable" }),
      )
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", send);

    await expect(configService.get("alas")).rejects.toEqual(
      new ApiError(409, "conflict", "Revision changed", conflict),
    );
    await expect(healthService.health()).rejects.toMatchObject({
      status: 503,
      code: "http_error",
      message: "Unavailable",
    });
    await expect(instanceService.list()).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
  });

  it("reads the current token on each request and hands off the raw event response", async () => {
    const response = new Response("Unauthorized", { status: 401 });
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ instances: [] }))
      .mockResolvedValueOnce(response);
    vi.stubGlobal("fetch", send);
    vi.stubGlobal("sessionStorage", {
      getItem: vi.fn().mockReturnValueOnce("first").mockReturnValueOnce("second"),
    });
    const { signal } = new AbortController();

    await expect(instanceService.list()).resolves.toEqual([]);
    await expect(eventService.open(signal)).resolves.toBe(response);
    expect(response.bodyUsed).toBe(false);
    expect(send).toHaveBeenNthCalledWith(1, "/api/v1/instances", {
      method: "GET",
      headers: { Authorization: "Bearer first" },
    });
    expect(send).toHaveBeenNthCalledWith(2, "/api/v1/events", {
      method: "GET",
      headers: { Authorization: "Bearer second" },
      signal,
    });
  });
});
