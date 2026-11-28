import { extendTailwindMerge } from "tailwind-merge";

/**
 * Merges class names, a later class replacing an earlier one of the same kind. It has to
 * know the theme's own font sizes (styles.css --text-*): unknown, text-body would count as
 * a text colour and replace text-ink, or be replaced by it.
 */
export const cn = extendTailwindMerge({
  extend: { theme: { text: ["micro", "control", "body", "log"] } },
});
