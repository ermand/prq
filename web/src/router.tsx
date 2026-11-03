import { createRouter, Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "./components/ui";
import { TableSkeleton } from "./components/skeleton";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    // The board is the only data source and it is read from local SQLite, so a
    // navigation never needs to refetch on a hunch.
    defaultPreload: "intent",
    /*
     * Every route here blocks its navigation on a loader, and before this there
     * was nothing on screen saying so: no `[aria-busy]`, no `[role=status]`, no
     * pulse anywhere in the app. One placeholder at the router covers all four
     * routes; a `pendingComponent` on the root route would only cover the root
     * loader, which is not where the reading happens.
     *
     * The threshold is a measurement, not TanStack's 1000ms default. These
     * loaders read local SQLite and return in single-digit milliseconds warm, so
     * 1000ms would never show; 250ms is past the point where a click still feels
     * instant and comfortably above the warm read, so the skeleton appears on a
     * cold or contended read and never strobes on an ordinary one.
     */
    defaultPendingComponent: TableSkeleton,
    defaultErrorComponent: PageError,
    defaultNotFoundComponent: PageNotFound,
    defaultPendingMs: 250,
  });
}

function PageError({ error }: ErrorComponentProps) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);

  async function retry() {
    setRetrying(true);
    try {
      await router.invalidate();
    } finally {
      setRetrying(false);
    }
  }

  return (
    <main className="flex min-h-0 flex-1 items-center justify-center px-4">
      <div className="w-full max-w-md space-y-4">
        <h1 className="text-title text-fg">Could not load this page</h1>
        <p role="alert" className="break-words text-body text-fg-muted">
          {error instanceof Error ? error.message : "The local data could not be read."}
        </p>
        <div className="flex items-center gap-4">
          <Button variant="primary" onClick={() => void retry()} disabled={retrying} aria-busy={retrying}>
            {retrying ? "Retrying…" : "Try again"}
          </Button>
          <Link to="/" className="text-body text-accent hover:underline">Back to board</Link>
        </div>
      </div>
    </main>
  );
}

function PageNotFound() {
  return (
    <main className="flex min-h-0 flex-1 items-center justify-center px-4">
      <div className="max-w-md space-y-3">
        <h1 className="text-title text-fg">Page not found</h1>
        <p className="text-body text-fg-muted">This address does not match a prq page.</p>
        <Link to="/" className="inline-flex text-body text-accent hover:underline">Back to board</Link>
      </div>
    </main>
  );
}
