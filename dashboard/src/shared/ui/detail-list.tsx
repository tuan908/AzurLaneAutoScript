import type { ReactNode } from "react";

import { cn } from "./cn";

export type Detail = { label: string; value: ReactNode; code?: boolean };

// Labels on the left, values on the right
export function DetailList({ details, className }: { details: Detail[]; className?: string }) {
  return (
    <dl
      className={cn(
        "grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4.5 gap-y-2 text-body",
        className,
      )}
    >
      {details.map((d) => (
        <div key={d.label} className="contents">
          <dt className="text-subtle">{d.label}</dt>
          <dd className={cn("wrap-anywhere", d.code && "font-code")}>{d.value}</dd>
        </div>
      ))}
    </dl>
  );
}
