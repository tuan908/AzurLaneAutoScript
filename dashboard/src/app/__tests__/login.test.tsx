import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { deferred } from "@/api/test-fixtures";

import { Login } from "../login";

describe("Login", () => {
  it("unlocks with the typed password", async () => {
    const onUnlock = vi.fn().mockResolvedValue(null);
    const screen = await render(<Login onUnlock={onUnlock} />);
    await screen.getByLabelText("Password").fill("hunter2");
    await screen.getByRole("button", { name: "Unlock" }).click();
    expect(onUnlock).toHaveBeenCalledWith("hunter2");
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("explains a rejection, marks the field and puts the focus back on it", async () => {
    const screen = await render(
      <Login onUnlock={() => Promise.resolve("The server rejected this password.")} />,
    );
    const password = screen.getByLabelText("Password");
    await password.fill("wrong");
    await screen.getByRole("button", { name: "Unlock" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("The server rejected this password.");
    await expect.element(password).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(password)
      .toHaveAccessibleDescription("The server rejected this password.");
    await expect.element(password).toHaveFocus();

    // Typing again clears the error
    await password.fill("better");
    await expect.element(password).not.toHaveAttribute("aria-invalid");
  });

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
