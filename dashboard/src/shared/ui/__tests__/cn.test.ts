import { describe, expect, it } from "vitest";

import { cn } from "../cn";

describe("cn", () => {
  it("knows the theme's font sizes apart from text colours", () => {
    expect(cn("text-ink text-sm", "text-body")).toBe("text-ink text-body");
    expect(cn("text-body text-secondary", "text-micro")).toBe("text-secondary text-micro");
    expect(cn("text-secondary", "text-accent")).toBe("text-accent");
  });
});
