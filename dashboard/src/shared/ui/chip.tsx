import type { ReactNode } from "react";

import { cn } from "./cn";
import { ToneDot } from "./status-badge";

export function Chip({
  tone,
  className,
  title,
  children,
}: {
  tone?: "ok" | "warn" | "bad";
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full bg-fill px-2.5 text-control text-secondary [&_strong]:font-semibold [&_strong]:text-ink",
        className,
      )}
    >
      {tone && <ToneDot tone={tone} />}
      {children}
    </span>
  );
}
