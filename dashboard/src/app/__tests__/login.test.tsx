import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { deferred } from "@/api/test-fixtures";

import { Login } from "../login";

describe("Login", () => {
  it("sends once while a check is pending", async () => {
    const answer = deferred<string | null>();
    const onUnlock = vi.fn(() => answer.promise);
    const screen = await render(<Login onUnlock={onUnlock} />);
    await screen.getByLabelText("Password").fill("hunter2");
    await screen.getByRole("button", { name: "Unlock" }).click();
    const pending = screen.getByRole("button", { name: "Unlocking…" });
    await expect.element(pending).toBeDisabled();
    await expect.element(screen.getByLabelText("Password")).toHaveAttribute("readonly");
    answer.resolve(null);
    await expect.element(screen.getByRole("button", { name: "Unlock" })).toBeEnabled();
    expect(onUnlock).toHaveBeenCalledOnce();
  });
});
