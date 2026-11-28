import { describe, expect, it, vi } from "vitest";
import * as z from "zod";

import {
  ApiError,
  HttpClient,
  HttpStatus,
  UriBuilder,
  type ClientHttpRequestInterceptor,
} from "../http-client";

const Ok = z.object({ ok: z.boolean() });

function client(send: typeof fetch) {
  return HttpClient.builder().baseUrl("/base/").fetch(send).build();
}

describe("UriBuilder", () => {
  it("expands positional and named variables, encoding each one", () => {
    expect(new UriBuilder().path("/a/{x}/{y}").build("p/q", 2)).toBe("/a/p%2Fq/2");
    expect(new UriBuilder().path("/a/{y}/{x}").build({ x: 1, y: "b c" })).toBe("/a/b%20c/1");
  });

  it("appends query parameters and skips missing ones", () => {
    expect(
      new UriBuilder().path("/l").queryParam("a", 1, 2).queryParam("b", undefined).build(),
    ).toBe("/l?a=1&a=2");
  });

  it("refuses a missing variable", () => {
    expect(() => new UriBuilder().path("/a/{id}").build()).toThrow("{id}");
  });
});

describe("HttpClient", () => {
  it("joins the base URL, leaves absolute URIs alone and sends default headers", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json({ ok: true })));
    const http = client(send).mutate().defaultHeader("X-App", "alas").build();

    await http.get().uri("/x").retrieve().body(Ok);
    await http.get().uri("https://elsewhere/y").retrieve().body(Ok);
    expect(send.mock.calls.map(([url]) => url)).toEqual(["/base/x", "https://elsewhere/y"]);
    expect(send.mock.calls[0]?.[1]).toEqual({ method: "GET", headers: { "X-App": "alas" } });
  });

  it("runs interceptors outermost first and lets them rewrite the request", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }));
    const order: string[] = [];
    const tag = (name: string): ClientHttpRequestInterceptor => ({
      intercept: (request, body, next) => {
        order.push(name);
        return next({ ...request, headers: { ...request.headers, [name]: "1" } }, body);
      },
    });
    const http = client(send)
      .mutate()
      .requestInterceptor(tag("A"))
      .requestInterceptor(tag("B"))
      .build();

    await http.post().uri("/x").body({ n: 1 }).retrieve().body(Ok);
    expect(order).toEqual(["A", "B"]);
    expect(send).toHaveBeenCalledWith("/base/x", {
      method: "POST",
      headers: { A: "1", B: "1", "Content-Type": "application/json" },
      body: '{"n":1}',
    });
  });

  it("keeps a caller's content type and sends strings as they are", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }));
    await client(send).put().uri("/x").contentType("text/plain").body("hi").retrieve().body(Ok);
    expect(send.mock.calls[0]?.[1]).toMatchObject({
      headers: { "Content-Type": "text/plain" },
      body: "hi",
    });
  });

  it("tries per-request handlers before defaults, then falls back to http_error", async () => {
    const send = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(new Response("nope", { status: 404, statusText: "Not Found" })),
      );
    const http = client(send)
      .mutate()
      .defaultStatusHandler(HttpStatus.is5xxServerError, () => {
        throw new Error("server");
      })
      .build();

    await expect(
      http
        .get()
        .uri("/x")
        .retrieve()
        .onStatus(HttpStatus.value(404), () => {
          throw new Error("missing");
        })
        .body(Ok),
    ).rejects.toThrow("missing");
    await expect(http.get().uri("/x").retrieve().body(Ok)).rejects.toEqual(
      new ApiError(404, "http_error", "Not Found"),
    );
  });

  it("treats a handler that returns as accepting the response", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }));
    const entity = await client(send)
      .delete()
      .uri("/x")
      .retrieve()
      .onStatus(HttpStatus.value(404), () => {})
      .toBodilessEntity();
    expect(entity.status).toBe(404);
  });

  it("returns status and headers with toEntity, and validates the body", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ok: true }, { headers: { ETag: "v1" } }))
      .mockResolvedValueOnce(Response.json({ ok: "yes" }));
    const http = client(send);

    const entity = await http.get().uri("/x").retrieve().toEntity(Ok);
    expect([entity.status, entity.headers.get("etag"), entity.body]).toEqual([
      200,
      "v1",
      { ok: true },
    ]);
    await expect(http.get().uri("/x").retrieve().body(Ok)).rejects.toMatchObject({
      code: "invalid_response",
      message: expect.stringContaining("GET /base/x"),
    });
  });

  it("hands the raw response to exchange without running status handlers", async () => {
    const response = new Response("down", { status: 503 });
    const send = vi.fn<typeof fetch>().mockResolvedValue(response);
    const got = await client(send)
      .get()
      .uri("/x")
      .exchange((request, res) => ({ uri: request.uri, res }));
    expect(got).toEqual({ uri: "/base/x", res: response });
  });
});
