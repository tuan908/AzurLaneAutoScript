import { defineConfig, devices } from "@playwright/test";

// The end-to-end tests run against a disposable ALAS copy that dev_tools/e2e_server.sh
// builds and serves with fake workers. Set ALAS_E2E_BASE to use a server of your own instead.
const port = 22368;
const external = process.env["ALAS_E2E_BASE"];
const base = external ?? `http://127.0.0.1:${port}`;
process.env["ALAS_E2E_BASE"] = base; // read by the specs, also in the worker processes

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false, // one server, shared profiles
  workers: 1,
  forbidOnly: !!process.env["CI"],
  retries: process.env["CI"] ? 1 : 0,
  reporter: process.env["CI"] ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    ...devices["Desktop Chrome"],
    trace: "retain-on-failure",
  },
  ...(external
    ? {}
    : {
        webServer: {
          command: `../dev_tools/e2e_server.sh ${port}`,
          url: `${base}/api/v1/health`,
          timeout: 180_000, // builds alasd and the dashboard first
          reuseExistingServer: false,
          gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
          stdout: "ignore",
          stderr: "pipe",
        },
      }),
});
