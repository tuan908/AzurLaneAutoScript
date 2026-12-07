import { describe, expect, it } from "vitest";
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

  it("stays as its owner says when following is controlled", async () => {
    const screen = await renderViewer(lines(5), 5, { follow: true });
    const follow = screen.getByRole("checkbox", { name: "Follow logs" });
    await follow.click();
    await expect.element(follow).toBeChecked();
  });
});
