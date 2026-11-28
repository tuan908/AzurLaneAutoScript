import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import type { LogLine } from "@/api/client";

import { LogViewer } from "../log-viewer";

const lines = (n: number): LogLine[] =>
  Array.from({ length: n }, (_, i) => ({ seq: i + 1, text: `line ${i + 1}` }));

function renderViewer(
  shown: LogLine[],
  total = shown.length,
  follow: Partial<Parameters<typeof LogViewer>[0]> = {},
) {
  return render(
    <LogViewer lines={shown} severities={new Map()} total={total} {...follow}>
      <LogViewer.Toolbar>
        <LogViewer.FollowToggle />
        <LogViewer.LineCount />
      </LogViewer.Toolbar>
      <LogViewer.Body>
        <LogViewer.Lines />
        <LogViewer.JumpToLatest />
      </LogViewer.Body>
    </LogViewer>,
  );
}

describe("LogViewer", () => {
  it("counts the lines shown against all lines", async () => {
    const screen = await renderViewer(lines(3), 10);
    await expect.element(screen.getByText("3 / 10 lines")).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Recent log lines" }))
      .toHaveTextContent("line 3");
  });

  it("says when there are no lines yet", async () => {
    const screen = await renderViewer([]);
    await expect.element(screen.getByText("No log lines yet.")).toBeVisible();
  });

  it("says when the filter hides every line", async () => {
    const screen = await renderViewer([], 5);
    await expect.element(screen.getByText("No line matches the filter.")).toBeVisible();
  });

  it("follows by default and offers Jump to latest once paused", async () => {
    const screen = await renderViewer(lines(50));
    const follow = screen.getByRole("checkbox", { name: "Follow logs" });
    await expect.element(follow).toBeChecked();
    expect(screen.getByRole("button", { name: /Jump to latest/ }).elements()).toHaveLength(0);
    await follow.click();
    await expect.element(follow).not.toBeChecked();
    await screen.getByRole("button", { name: "Jump to latest" }).click();
    await expect.element(follow).toBeChecked();
  });

  it("starts paused and reports why following changed", async () => {
    const onFollowChange = vi.fn();
    const screen = await renderViewer(lines(5), 5, { defaultFollow: false, onFollowChange });
    await screen.getByRole("button", { name: "Jump to latest" }).click();
    expect(onFollowChange).toHaveBeenCalledWith(true, expect.objectContaining({ reason: "jump" }));
  });

  it("stays as its owner says when following is controlled", async () => {
    const screen = await renderViewer(lines(5), 5, { follow: true });
    const follow = screen.getByRole("checkbox", { name: "Follow logs" });
    await follow.click();
    await expect.element(follow).toBeChecked();
  });
});
