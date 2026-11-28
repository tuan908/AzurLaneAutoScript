import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { httpMetrics } from "@/api/client";
import type { HttpObservation } from "@/api/http-observation";

import { ApiMetrics } from "../api-metrics";

afterEach(() => httpMetrics.reset());

const call = (o: Partial<HttpObservation>) =>
  httpMetrics.onStop({
    name: "GET /instances",
    method: "GET",
    uri: "/api/v1/instances",
    uriTemplate: "/instances",
    startTime: 0,
    retries: 0,
    status: 200,
    outcome: "success",
    durationMs: 12,
    ...o,
  });

describe("ApiMetrics", () => {
  it("waits for the first request", async () => {
    const screen = await render(<ApiMetrics />);
    await expect.element(screen.getByText("No requests yet.")).toBeVisible();
  });

  it("lists each request with its counts, and the last failure's request ID", async () => {
    call({});
    call({
      status: 503,
      outcome: "server_error",
      error: "http_error",
      retries: 2,
      requestId: "9f3a",
      durationMs: 1500,
    });
    const screen = await render(<ApiMetrics />);
    const row = screen.getByRole("row").filter({ hasText: "GET /instances" });
    await expect.element(row).toHaveTextContent("GET /instances");
    await expect.element(row).toHaveTextContent(/last error: http_error · request 9f3a/);
    await expect.element(row.getByRole("cell").nth(1)).toHaveTextContent("2"); // calls
    await expect.element(row.getByRole("cell").nth(2)).toHaveTextContent("1"); // failed
    await expect.element(row.getByRole("cell").nth(3)).toHaveTextContent("2"); // retries
    await expect.element(row.getByRole("cell").nth(4)).toHaveTextContent("1.5 s"); // p95
  });

  it("updates while it is shown", async () => {
    const screen = await render(<ApiMetrics />);
    call({ name: "GET /health", uriTemplate: "/health" });
    await expect.element(screen.getByText("GET /health")).toBeVisible();
  });
});
