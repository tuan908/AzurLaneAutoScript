import type { PartProps } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { part } from "./part";

type BannerTone = "bad" | "warn";

const TONE: Record<BannerTone, string> = {
  bad: "border-bad/30 bg-bad-soft",
  warn: "border-warn/30 bg-warn-soft",
};

// A problem is an alert and a warning a status, so screen readers say each as it appears.
// A banner whose text changes on its own, like a countdown, turns that off with announce={false}.
function Root({
  tone,
  announce = true,
  ...props
}: PartProps<"div"> & { tone: BannerTone; announce?: boolean }) {
  return part(
    "div",
    `flex flex-wrap items-center gap-x-4 gap-y-2 rounded-alas border px-3.5 py-3 text-body text-ink ${TONE[tone]}`,
    { role: announce ? (tone === "bad" ? "alert" : "status") : undefined, ...props },
  );
}

function Body(props: PartProps<"div">) {
  return part("div", "min-w-60 flex-1", props);
}

function Title(props: PartProps<"strong">) {
  return part("strong", "block", props);
}

function Actions(props: PartProps<"div">) {
  return part("div", "flex shrink-0 flex-wrap gap-2", props);
}

type BannerProps = {
  tone: BannerTone;
  heading?: string;
  action?: ReactNode;
  announce?: boolean;
  children: ReactNode;
};

export function Banner({ tone, heading, action, announce = true, children }: BannerProps) {
  return (
    <Root tone={tone} announce={announce}>
      <Body>
        {heading && <Title>{heading}</Title>}
        {children}
      </Body>
      {action && <Actions>{action}</Actions>}
    </Root>
  );
}

Banner.Root = Root;
Banner.Body = Body;
Banner.Title = Title;
Banner.Actions = Actions;
