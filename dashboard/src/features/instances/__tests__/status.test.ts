import { describe, expect, it } from "vitest";

import type { InstanceStatus } from "@/api/client";
import { instanceFixture as make } from "@/api/test-fixtures";

import { attentionFlag, healthTone } from "../status";
import { workspaceBanners } from "../workspace-banners";

type Health = NonNullable<InstanceStatus["health"]>;
const health = (state: Health["state"], gaveUp = false): Health => ({
  state,
  detail: "",
  recovery: {
    policy: { autoRestart: false, restartOnStall: false, stallMinutes: 30 },
    restartsLastHour: 0,
    nextAttemptAt: null,
    pendingReason: null,
    gaveUp,
  },
});

describe("healthTone", () => {
  it("puts the most urgent signal first", () => {
    expect(healthTone(make({ state: "failed", health: health("human_takeover") }))).toEqual({
      tone: "bad",
      label: "Needs you",
    });
    expect(healthTone(make({ state: "running", health: health("ok", true) }))).toEqual({
      tone: "bad",
      label: "Gave up",
    });
    expect(
      healthTone(
        make({
          state: "running",
          currentTask: "Commission",
          health: health("stalled"),
        }),
      ).label,
    ).toBe("Stalled");
    expect(
      healthTone(
        make({
          state: "running",
          currentTask: "Commission",
          health: health("ok"),
        }),
      ),
    ).toEqual({ tone: "ok", label: "Running" });
    expect(healthTone(make({ state: "running", health: health("idle") })).label).toBe("Idle");
    expect(healthTone(make({ state: "stopped" }))).toEqual({
      tone: "idle",
      label: "Stopped",
    });
    expect(healthTone(make({ state: "running", unmanaged: true })).label).toBe("External");
  });
});

describe("attentionFlag", () => {
  it("names the most urgent problem, or nothing", () => {
    expect(attentionFlag(make({ health: health("human_takeover", true) }))).toBe("gave up");
    expect(attentionFlag(make({ health: health("stalled"), unmanaged: true }))).toBe("stalled");
    expect(attentionFlag(make({ unmanaged: true }))).toBe("external");
    expect(attentionFlag(make({ health: health("ok") }))).toBeNull();
  });
});

const titles = (...args: Parameters<typeof workspaceBanners>) =>
  workspaceBanners(...args).map((b) => b.title);

describe("workspaceBanners", () => {
  it("shows a failed command and an outside worker beside the worker's one problem", () => {
    const status = make({ unmanaged: true, health: health("human_takeover", true) });
    expect(titles(status, new Error("nope"), null)).toEqual([
      "Command failed",
      "Started outside this server",
      "Alas needs you",
    ]);
  });
});
