import { expect, test } from "@playwright/test";

import { instanceFixture } from "../src/api/test-fixtures";

const origin = "http://dashboard.test";
const base = process.env["ALAS_E2E_BASE"];
const fixtureToken = "gameopt-test-password";

test("authenticated operator can open GameOpt, import locally, and reach profile health", async ({
  page,
}) => {
  const nonReadRequests: string[] = [];
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/dashboard/")) {
      await route.fulfill({ response: await route.fetch({ url: `${base}${path}` }) });
      return;
    }
    if (request.method() !== "GET") nonReadRequests.push(path);
    if (path === "/api/v1/instances") {
      if (request.headers()["authorization"] === `Bearer ${fixtureToken}`) {
        await route.fulfill({ json: { instances: [instanceFixture()] } });
      } else {
        await route.fulfill({
          status: 401,
          json: { error: { code: "unauthorized", message: "Password required" } },
        });
      }
      return;
    }
    if (path === "/api/v1/events") {
      await route.fulfill({
        contentType: "text/event-stream",
        body: 'event: resync\ndata: {"streamId":"gameopt-test"}\n\n',
      });
      return;
    }
    await route.fulfill({ status: 404, json: {} });
  });

  await page.goto(`${origin}/dashboard/#/tools/gameopt`);
  await expect(page.getByRole("heading", { name: "GameOpt", exact: true })).toHaveCount(0);
  await page.getByLabel("Password", { exact: true }).fill(fixtureToken);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page.getByRole("heading", { name: "GameOpt", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "GameOpt", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );

  await page.getByLabel("Open a GameOpt report").setInputFiles({
    name: "local-discovery.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        schema_version: 1,
        read_only: true,
        host: {
          os: "windows",
          arch: "x86_64",
          logical_cpus: 8,
          total_physical_memory_bytes: 8 * 2 ** 30,
        },
        process_scan: "complete",
        mumu_process_candidates: [{ pid: 316, role: "vm", image: "private-path-marker" }],
        warnings: [],
      }),
    ),
  });
  await expect(page.getByText("Discovery complete")).toBeVisible();
  await expect(page.getByText("private-path-marker")).toHaveCount(0);
  await page.getByRole("button", { name: "PID 316 (vm)" }).click();
  await expect(page.getByText(/observe --pid 316/)).toBeVisible();
  await expect(page.getByRole("link", { name: "alas Health" })).toHaveAttribute(
    "href",
    /#\/alas\/health$/,
  );
  expect(nonReadRequests).toEqual([]);
});
