import { afterEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { HttpClient } from "../http-client";
import {
  isTimeout,
  newRequestId,
  REQUEST_ID_HEADER,
  RequestIdInterceptor,
  RETRY_DISABLED,
  RetryInterceptor,
  TIMEOUT_MS,
  TimeoutInterceptor,
  type RetryOptions,
} from "../http-interceptors";

const Ok = z.object({ ok: z.boolean() });
const ok = () => Response.json({ ok: true });

afterEach(() => vi.useRealTimers());

/** A fetch that never answers, but rejects with the signal's reason like the real one. */
const hang: typeof fetch = (_input, init) =>
  new Promise((_, reject) =>
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
  );

function client(send: typeof fetch, retry: RetryOptions = {}, timeoutMs = 0) {
  return HttpClient.builder()
    .fetch(send)
    .requestInterceptor(new RetryInterceptor({ random: () => 0, ...retry }))
    .requestInterceptor(new TimeoutInterceptor(timeoutMs))
    .build();
}

/** Settles `promise` while fake timers run, recording when each fetch happened. */
async function settle<T>(promise: Promise<T>) {
  const outcome = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.runAllTimersAsync();
  return outcome;
}

describe("RetryInterceptor", () => {
  it("backs off exponentially between attempts on transient statuses", async () => {
    vi.useFakeTimers();
    const at: number[] = [];
    const send = vi.fn<typeof fetch>().mockImplementation(async () => {
      at.push(Date.now());
      return at.length < 3 ? new Response("", { status: 503 }) : ok();
    });
    const start = Date.now();

    await settle(client(send, { initialDelayMs: 100 }).get().uri("/x").retrieve().body(Ok));
    expect(at.map((t) => t - start)).toEqual([0, 100, 300]);
  });

  it("returns the last response once the attempts run out", async () => {
    vi.useFakeTimers();
    const send = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response("", { status: 502 }));
    const result = await settle(
      client(send, { maxAttempts: 2 }).get().uri("/x").retrieve().body(Ok),
    );
    expect(result).toMatchObject({ error: { status: 502 } });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("honours Retry-After, but gives up when it asks for longer than maxDelayMs", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    const at: number[] = [];
    const send = vi.fn<typeof fetch>().mockImplementation(async () => {
      at.push(Date.now() - start);
      return at.length === 1
        ? new Response("", { status: 429, headers: { "Retry-After": "2" } })
        : ok();
    });
    await settle(client(send).get().uri("/x").retrieve().body(Ok));
    expect(at).toEqual([0, 2000]);

    const slow = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("", { status: 503, headers: { "Retry-After": "60" } }));
    const result = await settle(client(slow).get().uri("/x").retrieve().body(Ok));
    expect(result).toMatchObject({ error: { status: 503 } });
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it("retries network failures, but not other errors, writes, or opted-out requests", async () => {
    vi.useFakeTimers();
    const flaky = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(ok());
    expect(await settle(client(flaky).get().uri("/x").retrieve().body(Ok))).toEqual({
      value: { ok: true },
    });

    const broken = vi.fn<typeof fetch>().mockRejectedValue(new RangeError("bug"));
    await settle(client(broken).get().uri("/x").retrieve().body(Ok));
    const write = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 503 }));
    await settle(client(write).post().uri("/x").body({}).retrieve().body(Ok));
    const optOut = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 503 }));
    await settle(
      client(optOut).get().uri("/x").attribute(RETRY_DISABLED, true).retrieve().body(Ok),
    );
    expect([broken, write, optOut].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it("stops waiting as soon as the caller aborts", async () => {
    vi.useFakeTimers();
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 503 }));
    const caller = new AbortController();
    const call = client(send, { initialDelayMs: 10_000 })
      .get()
      .uri("/x")
      .signal(caller.signal)
      .retrieve()
      .body(Ok);
    const outcome = call.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10);
    caller.abort(new Error("left the page"));
    expect(await outcome).toEqual(new Error("left the page"));
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("TimeoutInterceptor", () => {
  it("fails a slow attempt with a TimeoutError and retries it", async () => {
    vi.useFakeTimers();
    const send = vi.fn<typeof fetch>(hang);
    const result = await settle(
      client(send, { maxAttempts: 2 }, 1000).get().uri("/x").retrieve().body(Ok),
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(isTimeout((result as { error: unknown }).error)).toBe(true);
  });

  it("does not time out the body, and can be switched off per request", async () => {
    vi.useFakeTimers();
    const send = vi.fn<typeof fetch>().mockResolvedValue(ok());
    await settle(client(send, {}, 1000).get().uri("/x").retrieve().body(Ok));
    const signal = send.mock.calls[0]?.[1]?.signal;
    await vi.advanceTimersByTimeAsync(5000);
    expect(signal?.aborted).toBe(false);

    const slow = vi.fn<typeof fetch>(hang);
    const call = client(slow, { maxAttempts: 1 }, 1000)
      .get()
      .uri("/x")
      .attribute(TIMEOUT_MS, 0)
      .retrieve()
      .body(Ok);
    let settled = false;
    void call.finally(() => (settled = true)).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
  });
});

describe("RequestIdInterceptor", () => {
  it("sends one ID per call, keeps a caller's own, and puts it on the observation", async () => {
    const ids: string[] = [];
    let next = 0;
    const http = HttpClient.builder()
      .fetch(async (_url, init) => {
        ids.push(
          Object.entries(init?.headers ?? {}).find(
            ([name]) => name.toLowerCase() === REQUEST_ID_HEADER.toLowerCase(),
          )?.[1] ?? "",
        );
        return ok();
      })
      .requestInterceptor(new RequestIdInterceptor(() => `id-${++next}`))
      .observationHandler({ onStop: (o) => void ids.push(`observed ${o.requestId}`) })
      .build();

    await http.get().uri("/a").retrieve().body(Ok);
    await http.get().uri("/b").header("x-request-id", "mine").retrieve().body(Ok);
    expect(ids).toEqual(["id-1", "observed id-1", "mine", "observed mine"]);
  });

  it("makes IDs alasd accepts", () => {
    const made = new Set(Array.from({ length: 50 }, newRequestId));
    expect(made.size).toBe(50);
    for (const id of made) expect(id).toMatch(/^[A-Za-z0-9._:-]{1,64}$/);
  });
});
