// render() for component tests that use TanStack Query: a fresh client per test, no retries.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { render } from "vitest-browser-react";

export async function renderWithQuery(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return { client, screen };
}
