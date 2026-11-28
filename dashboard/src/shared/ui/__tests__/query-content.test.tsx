import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { QueryContent } from "../query-content";

const query = <T,>(state: Partial<Parameters<typeof QueryContent<T>>[0]["query"]>) => ({
  data: undefined,
  error: null,
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
  ...state,
});

describe("QueryContent", () => {
  it("says it is loading until there is data", async () => {
    const screen = await render(
      <QueryContent query={query<string>({})} label="task queue">
        {(data) => <p>{data}</p>}
      </QueryContent>,
    );
    await expect.element(screen.getByRole("status")).toHaveTextContent("Loading task queue…");
  });

  it("shows the data", async () => {
    const screen = await render(
      <QueryContent query={query({ data: "three tasks" })} label="task queue">
        {(data) => <p>{data}</p>}
      </QueryContent>,
    );
    await expect.element(screen.getByText("three tasks")).toBeVisible();
    expect(screen.getByRole("status").elements()).toHaveLength(0);
  });

  it("tells a failed first load from stale data, and retries", async () => {
    const refetch = vi.fn();
    const failed = await render(
      <QueryContent
        query={query<string>({ isError: true, error: new Error("503"), refetch })}
        label="task queue"
      >
        {(data) => <p>{data}</p>}
      </QueryContent>,
    );
    await expect.element(failed.getByText("Could not load task queue.")).toBeVisible();
    await failed.getByRole("button", { name: "Retry task queue" }).click();
    expect(refetch).toHaveBeenCalledOnce();

    const stale = await render(
      <QueryContent
        query={query({ data: "old tasks", isError: true, error: new Error("503") })}
        label="task queue"
      >
        {(data) => <p>{data}</p>}
      </QueryContent>,
    );
    await expect
      .element(stale.getByText("Showing stale task queue. The latest request failed."))
      .toBeVisible();
    await expect.element(stale.getByText("old tasks")).toBeVisible();
  });
});
