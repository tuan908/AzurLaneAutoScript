import { fileURLToPath } from "node:url";

import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// The backend (python gui.py) serves the built app at /dashboard/ and the API at /api/v1.
// In dev, proxy the API and present the backend's own origin, so its cross-site check passes.
const backend =
  (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env[
    "ALAS_BACKEND"
  ] ?? "http://127.0.0.1:22267";

export default defineConfig({
  base: "/dashboard/",
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          // zod/compile installs its compiler when this chunk evaluates. Every chunk that builds
          // schemas imports it, so ESM order runs the install before any schema is constructed,
          // wherever the bundler places the schema modules.
          groups: [{ name: "zod", test: /[\\/]node_modules[\\/]zod[\\/]/ }],
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": {
        target: backend,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (req) => {
            if (req.getHeader("origin")) req.setHeader("origin", backend);
          });
        },
      },
    },
  },
  test: {
    projects: [
      // Logic, in Node: src/**/__tests__/*.test.ts
      { extends: true, test: { name: "unit", environment: "node", include: ["src/**/*.test.ts"] } },
      // React components, in a real Chromium with the app's styles: *.test.tsx
      {
        extends: true,
        // Scan the tests' imports at startup: a dependency found later makes Vite optimize
        // it and reload the browser, which fails the test files being imported
        optimizeDeps: { entries: ["src/**/*.test.tsx"] },
        test: {
          name: "components",
          include: ["src/**/*.test.tsx"],
          setupFiles: ["src/__tests__/browser-setup.ts"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }],
            screenshotFailures: false,
          },
        },
      },
    ],
  },
});
