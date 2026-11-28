import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { ApiError } from "@/api/client";

import { SaveBar } from "../save-bar";
import type { useConfigEditor } from "../use-config-editor";

type Editor = ReturnType<typeof useConfigEditor>;

// The parts of the editor the bar reads, with handlers to observe
type Read = "edits" | "errors" | "conflict" | "busy" | "blocked" | "error";
type Called = "submit" | "discard" | "reload";
function editor(overrides: Partial<Pick<Editor, Read | Called>> = {}): Editor {
  return {
    edits: {},
    errors: {},
    conflict: false,
    busy: false,
    blocked: false,
    error: null,
    submit: vi.fn(),
    discard: vi.fn(),
    reload: vi.fn(() => Promise.resolve()),
    ...overrides,
  } as unknown as Editor;
}

describe("SaveBar", () => {
  it("stays away while there is nothing to save", async () => {
    const screen = await render(<SaveBar editor={editor()} saveBlocked={false} />);
    expect(screen.getByRole("region").elements()).toHaveLength(0);
  });

  it("counts the edits and saves or discards them", async () => {
    const e = editor({ edits: { "A.B.C": 1, "A.B.D": 2 } });
    const screen = await render(<SaveBar editor={e} saveBlocked={false} />);
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    await expect.element(bar).toHaveTextContent("2 unsaved changes");
    await bar.getByRole("button", { name: "Save (2)" }).click();
    await bar.getByRole("button", { name: "Discard" }).click();
    expect(e.submit).toHaveBeenCalledOnce();
    expect(e.discard).toHaveBeenCalledOnce();
  });

  it("does not save while blocked", async () => {
    const screen = await render(
      <SaveBar editor={editor({ edits: { "A.B.C": 1 } })} saveBlocked={true} />,
    );
    await expect.element(screen.getByRole("button", { name: "Save (1)" })).toBeDisabled();
  });

  it("lists the rejected fields and takes the focus to them", async () => {
    const screen = await render(
      <SaveBar
        editor={editor({
          edits: { "A.B.C": "x" },
          errors: { "A.B.C": "Enter a number" },
          error: new ApiError(400, "invalid", "Some values are invalid"),
        })}
        saveBlocked={false}
      />,
    );
    const summary = screen.getByText("Fix these settings before saving.");
    await expect.element(summary).toBeVisible();
    await expect.element(screen.getByText("A.B.C: Enter a number")).toBeVisible();
    // The focus moves to the summary so a screen reader reads it
    await expect
      .element(
        screen
          .getByText("A.B.C: Enter a number")
          .element()
          .closest("[tabindex='-1']")! as HTMLElement,
      )
      .toHaveFocus();
  });

  it("offers to reload when the config changed elsewhere", async () => {
    const e = editor({ edits: { "A.B.C": 1 }, conflict: true });
    const screen = await render(<SaveBar editor={e} saveBlocked={false} />);
    await expect.element(screen.getByText(/changed elsewhere/)).toBeVisible();
    await screen.getByRole("button", { name: "Reload, discard my edits" }).click();
    expect(e.reload).toHaveBeenCalledOnce();
  });
});
