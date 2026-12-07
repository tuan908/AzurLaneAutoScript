import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { Banner } from "../banner";

describe("shared parts", () => {
  it("announces a problem as an alert and a warning as a status, unless told not to", async () => {
    const screen = await render(
      <>
        <Banner tone="bad">broken</Banner>
        <Banner tone="warn">careful</Banner>
        <Banner tone="warn" announce={false}>
          ticking
        </Banner>
      </>,
    );
    await expect.element(screen.getByRole("alert")).toHaveTextContent("broken");
    await expect.element(screen.getByRole("status")).toHaveTextContent("careful");
  });
});
