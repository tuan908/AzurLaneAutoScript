import type { PartProps } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { part } from "./part";
import { ToneDot } from "./status-badge";

// A small fact in a pill; <strong> inside it is the value
export function Chip({
  tone,
  children,
  ...props
}: Omit<PartProps<"span">, "children"> & {
  tone?: "ok" | "warn" | "bad" | undefined;
  children: ReactNode;
}) {
  return part(
    "span",
    "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full bg-fill px-2.5 text-control text-secondary [&_strong]:font-semibold [&_strong]:text-ink",
    {
      ...props,
      children: (
        <>
          {tone && <ToneDot tone={tone} />}
          {children}
        </>
      ),
    },
  );
}
