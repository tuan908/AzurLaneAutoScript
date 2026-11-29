import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { Banner } from "../banner";
import { Card } from "../card";
import { Chip } from "../chip";
import { StatusBadge, ToneDot } from "../status-badge";
import { toneDot } from "../tone";

describe("shared parts", () => {
  it("lets a caller's class replace a base class of the same kind", async () => {
    const screen = await render(<Card className="px-2">body</Card>);
    const card = screen.getByText("body").element();
    expect(card.className).toContain("px-2");
    expect(card.className).not.toContain("px-4.5");
  });

  it("renders a part as the caller's element", async () => {
    const screen = await render(
      // oxlint-disable-next-line jsx-a11y/heading-has-content -- render gets the title's children
      <Card.Title render={<h2 />}>Title</Card.Title>,
    );
    await expect.element(screen.getByRole("heading", { level: 2, name: "Title" })).toBeVisible();
  });

  it("builds the usual card header from props", async () => {
    const screen = await render(
      <Card heading="Queue" description="by next run" action={<button>More</button>}>
        body
      </Card>,
    );
    await expect.element(screen.getByRole("heading", { name: "Queue" })).toBeVisible();
    await expect.element(screen.getByText("by next run")).toBeVisible();
  });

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

  it("shows tones as colors, and an unknown tone as idle", async () => {
    expect(toneDot("ok")).toBe("bg-ok");
    expect(toneDot("mystery")).toBe("bg-idle");
    const screen = await render(
      <>
        <StatusBadge tone="ok" size="large" live>
          Running
        </StatusBadge>
        <Chip tone="bad">Offline</Chip>
        <ToneDot tone="warn" data-testid="dot" />
      </>,
    );
    const badge = screen.getByText("Running").element();
    expect(badge.className).toContain("h-7");
    expect(badge.className).toContain("animate-pulse");
    expect(screen.getByTestId("dot").element()).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("Offline").element().querySelector(".bg-bad")).not.toBeNull();
  });
});
