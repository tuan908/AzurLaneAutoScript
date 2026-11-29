import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithQuery } from "@/__tests__/render";
import { recoveryService, type InstanceStatus } from "@/api/client";
import { queryKeys } from "@/api/query-keys";
import { MAX_RESTARTS_PER_HOUR, MAX_STALL_MINUTES } from "@/api/schemas";
import { instanceFixture } from "@/api/test-fixtures";

import { RecoveryControls } from "../recovery-controls";

afterEach(() => vi.restoreAllMocks());

const status: InstanceStatus = instanceFixture({
  health: {
    state: "ok",
    detail: "",
    recovery: {
      policy: { autoRestart: true, restartOnStall: false, stallMinutes: 30 },
      restartsLastHour: 0,
      nextAttemptAt: null,
      pendingReason: null,
      gaveUp: false,
    },
  },
});
const policy = { maxRestartsPerHour: 3, backoffSeconds: [30, 120], instances: {} };

async function renderControls() {
  vi.spyOn(recoveryService, "snapshot").mockResolvedValue({ policy, history: [] });
  const update = vi.spyOn(recoveryService, "updatePolicy").mockResolvedValue({ policy });
  const { screen, client } = await renderWithQuery(<RecoveryControls status={status} />);
  client.setQueryData(queryKeys.recovery, { policy, history: [] });
  return { screen, update };
}

describe("RecoveryControls", () => {
  it("changes this instance's policy with a switch", async () => {
    const { screen, update } = await renderControls();
    await screen.getByRole("switch", { name: "Restart when the worker crashes" }).click();
    await vi.waitFor(() =>
      expect(update).toHaveBeenCalledWith({ instances: { alas: { autoRestart: false } } }),
    );
  });

  it("names and describes each control from its option's text", async () => {
    const { screen } = await renderControls();
    const stall = screen.getByRole("spinbutton", { name: "Stall time (minutes)", exact: true });
    await expect.element(stall).toHaveAccessibleDescription("0 turns stall detection off");
    await expect
      .element(screen.getByRole("switch", { name: "Restart when a task stalls" }))
      .toHaveAccessibleDescription(/nothing was logged/);
  });

  it("checks the stall time when the field is left, and saves a valid one", async () => {
    const { screen, update } = await renderControls();
    const stall = screen.getByRole("spinbutton", { name: /Stall time/ });
    await expect.element(stall).toHaveAttribute("max", String(MAX_STALL_MINUTES));

    await stall.fill("");
    await screen.getByRole("heading", { name: /Recovery for/ }).click(); // leave the field
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Enter a number");
    await expect.element(stall).toHaveAttribute("aria-invalid", "true");
    expect(update).not.toHaveBeenCalled();

    await stall.fill("45");
    await screen.getByRole("heading", { name: /Recovery for/ }).click();
    await vi.waitFor(() =>
      expect(update).toHaveBeenCalledWith({ instances: { alas: { stallMinutes: 45 } } }),
    );
    await expect.element(stall).not.toHaveAttribute("aria-invalid");
  });

  it("refuses a limit above the contract's maximum", async () => {
    const { screen, update } = await renderControls();
    const max = screen.getByRole("spinbutton", { name: /Restarts per hour/ });
    await expect.element(max).toHaveAttribute("max", String(MAX_RESTARTS_PER_HOUR));
    await max.fill(String(MAX_RESTARTS_PER_HOUR + 1));
    await screen.getByRole("heading", { name: /Recovery for/ }).click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(update).not.toHaveBeenCalled();
  });
});
