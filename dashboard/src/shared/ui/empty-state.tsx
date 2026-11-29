import type { PartProps } from "@ui-sdk/react/primitive";

import { part } from "./part";

// What a list or card says when it has nothing to show
export function EmptyState(props: PartProps<"div">) {
  return part("div", "py-4.5 text-center text-body text-subtle", props);
}
