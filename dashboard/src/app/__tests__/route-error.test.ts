import { describe, expect, it } from "vitest";

import { isStaleBuild } from "../route-error";

describe("isStaleBuild", () => {
  it("recognises a missing lazy view in every browser engine", () => {
    for (const message of [
      "Failed to fetch dynamically imported module: http://x/dashboard/assets/logs-1.js",
      "error loading dynamically imported module: http://x/dashboard/assets/logs-1.js",
      "Importing a module script failed.",
    ])
      expect(isStaleBuild(new TypeError(message))).toBe(true);
  });

  it("leaves other errors alone", () => {
    expect(isStaleBuild(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isStaleBuild("network down")).toBe(false);
  });
});
