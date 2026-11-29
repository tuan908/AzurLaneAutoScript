import { useRouter, type ErrorComponentProps } from "@tanstack/react-router";

import { Banner } from "@/shared/ui/banner";
import { Button } from "@/shared/ui/button";

// What browsers say when a lazy view's file is gone: the server was updated while this tab
// was open, and the new build has other file names.
const STALE_BUILD = [
  "Failed to fetch dynamically imported module", // Chromium
  "error loading dynamically imported module", // Firefox
  "Importing a module script failed", // Safari
];

export function isStaleBuild(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return STALE_BUILD.some((text) => message.includes(text));
}

/** A view that failed to load or render. Reloading is offered, never automatic: no loop. */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  if (isStaleBuild(error)) {
    return (
      <div className="p-4">
        <Banner
          tone="warn"
          action={
            <Button size="small" onClick={() => window.location.reload()}>
              Reload
            </Button>
          }
        >
          The dashboard was updated. Reload to use the new version.
        </Banner>
      </div>
    );
  }
  return (
    <div className="p-4">
      <Banner
        tone="bad"
        action={
          <Button
            size="small"
            onClick={() => {
              reset();
              void router.invalidate();
            }}
          >
            Try again
          </Button>
        }
      >
        This view failed: {error instanceof Error ? error.message : String(error)}
      </Banner>
    </div>
  );
}
