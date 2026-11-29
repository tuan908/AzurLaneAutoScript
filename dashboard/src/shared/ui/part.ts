import { renderElement, type PartProps } from "@ui-sdk/react/primitive";
import type { JSX } from "react";

import { cn } from "./cn";

/**
 * Renders a styled part the way ui-sdk renders its own: the tag, or what `render` gives, with
 * the caller's props. Its class names go after `base` through cn, so a caller's class replaces
 * a base class of the same kind instead of fighting it.
 */
export function part<Tag extends keyof JSX.IntrinsicElements>(
  tag: Tag,
  base: string,
  { render, className, ...props }: PartProps<Tag>,
) {
  return renderElement(
    tag,
    {
      ...props,
      className:
        typeof className === "function" ? () => cn(base, className({})) : cn(base, className),
    },
    render,
  );
}
