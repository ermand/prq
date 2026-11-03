/** Primary navigation stays fully visible at the narrowest supported width. */

import { Link } from "@tanstack/react-router";
import type { SyncStatus } from "../server/board";
import { Mark } from "./mark";
import { SyncAges } from "./sync-status";
import { APP_NAV, PAGE_FRAME } from "./system";

const TABS = [
  { to: "/", label: "Board", hint: "open pull requests that concern you" },
  { to: "/repos", label: "Projects", hint: "every project, from stored history" },
  { to: "/people", label: "People", hint: "contribution profiles" },
  { to: "/settings", label: "Settings", hint: "which projects prq tracks" },
] as const;

export function Nav({ status }: { status: SyncStatus | null }) {
  return (
    <nav className={APP_NAV} aria-label="Primary">
      <div className={`${PAGE_FRAME} flex h-full items-center gap-2 sm:gap-6`}>
        <Link to="/" aria-label="prq home" className="flex shrink-0 items-center gap-2 rounded-md">
          <Mark />
          <span className="hidden font-mono text-title tracking-tight text-fg sm:inline">prq</span>
        </Link>
        <ul className="flex h-full min-w-0 items-center gap-0.5 sm:gap-1">
          {TABS.map((tab) => (
            <li key={tab.to}>
              <Link
                to={tab.to}
                title={tab.hint}
                // `exact` on the board only: every other route would otherwise
                // stay highlighted, since `/` is a prefix of all of them.
                activeOptions={{ exact: tab.to === "/" }}
                activeProps={{
                  className:
                    "inline-flex h-8 items-center rounded-md bg-surface-raised px-2 text-chip text-fg sm:px-3",
                }}
                inactiveProps={{
                  className:
                    "inline-flex h-8 items-center rounded-md px-2 text-chip text-fg-muted transition-colors hover:bg-surface hover:text-fg sm:px-3",
                }}
              >
                {tab.label}
              </Link>
            </li>
          ))}
        </ul>
        {/* From `md` up. Below it the tabs need the width, and the board's own
            summary carries the same ages instead. */}
        {status !== null && <SyncAges status={status} className="ml-auto hidden md:inline-flex" />}
      </div>
    </nav>
  );
}
