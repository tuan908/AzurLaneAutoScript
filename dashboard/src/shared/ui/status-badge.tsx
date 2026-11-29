import type { PartProps } from "@ui-sdk/react/primitive";
import { cva, type VariantProps } from "class-variance-authority";

import { part } from "./part";
import { toneDot, tonePill } from "./tone";

export { toneDot } from "./tone";

const badge = cva(
  "inline-flex items-center gap-1.5 rounded-full font-semibold whitespace-nowrap before:size-1.75 before:rounded-full before:bg-current",
  {
    variants: {
      size: { default: "h-5.5 px-2.25 text-xs", large: "h-7 px-3 text-body" },
      // For a state that is still going on, like a running worker
      live: { true: "motion-safe:before:animate-pulse", false: "" },
    },
    defaultVariants: { size: "default", live: false },
  },
);

type BadgeProps = PartProps<"span"> & VariantProps<typeof badge> & { tone: string };

export function StatusBadge({ tone, size, live, ...props }: BadgeProps) {
  return part("span", `${badge({ size, live })} ${tonePill(tone)}`, props);
}

// A status color as a small dot, beside text that says the same thing
export function ToneDot({ tone, ...props }: PartProps<"span"> & { tone: string }) {
  return part("span", `inline-block size-2 shrink-0 rounded-full ${toneDot(tone)}`, {
    "aria-hidden": true,
    ...props,
  });
}
