import type { PartProps } from "@ui-sdk/react/primitive";

import { part } from "./part";

export function SectionLabel(props: PartProps<"span">) {
  return part("span", "text-micro font-semibold tracking-[.06em] uppercase text-subtle", props);
}
