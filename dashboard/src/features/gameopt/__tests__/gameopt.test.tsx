import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { GameOptPage } from "../gameopt";

vi.mock("@/features/instances/queries", () => ({
  useInstances: () => ({ data: [] }),
}));

describe("GameOpt local evidence view", () => {
  it("imports a local report, copies a PID command and clears the evidence", async () => {
    const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    try {
      const screen = await render(<GameOptPage />);
      const input = screen.getByLabelText("Open a GameOpt report").element();
      if (!(input instanceof HTMLInputElement)) throw new Error("File field is missing");
      const file = new File(
        [
          JSON.stringify({
            schema_version: 1,
            read_only: true,
            host: {
              os: "windows",
              arch: "x86_64",
              logical_cpus: 8,
              total_physical_memory_bytes: 8 * 2 ** 30,
            },
            process_scan: "complete",
            mumu_process_candidates: [{ pid: 316, role: "vm", image: "sensitive path" }],
            warnings: [],
          }),
        ],
        "private-report.json",
      );
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));

      await expect.element(screen.getByText("Discovery complete")).toBeVisible();
      expect(input.value).toBe("");
      expect(screen.getByText("sensitive path").elements()).toHaveLength(0);
      await screen.getByRole("button", { name: "PID 316 (vm)" }).click();
      await screen
        .getByRole("button", { name: "Copy: Observe a PID you verified in Task Manager" })
        .click();
      expect(clipboard).toHaveBeenCalledWith(
        "& $g observe --pid 316 --duration 61 --interval-ms 1000 > observation.jsonl",
      );
      await screen.getByRole("button", { name: "Clear report" }).click();
      expect(screen.getByText("Discovery complete").elements()).toHaveLength(0);
      expect(screen.getByText(/observe --pid PID/).elements()).toHaveLength(1);
    } finally {
      clipboard.mockRestore();
    }
  });
});
