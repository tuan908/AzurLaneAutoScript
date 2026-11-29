import type { ReactNode } from "react";

// What a list or card says when it has nothing to show
export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="py-4.5 text-center text-body text-subtle">{children}</div>;
}
