/**
 * The one navigation bar.
 *
 * Deliberately thin, and deliberately not merged into each page's own header.
 * Merging would mean every page injecting controls into a shared bar through
 * context or a portal, which costs more than the ~30px it saves — and vertical
 * space on this board is real, so the strip carries links and nothing else.
 */

import { Link } from "@tanstack/react-router";
import { Mark } from "./mark";
import { APP_NAV, PAGE_FRAME } from "./system";

const TABS = [
  { to: "/", label: "Board", hint: "open pull requests that concern you" },
  { to: "/repos", label: "Projects", hint: "every project, from stored history" },
  { to: "/people", label: "People", hint: "contribution profiles" },
  { to: "/settings", label: "Settings", hint: "which projects prq tracks" },
] as const;

export function Nav() {
  return (
    <nav className={APP_NAV} aria-label="Primary">
      <div className={`${PAGE_FRAME} flex h-full items-center gap-4 overflow-x-auto`}>
        {/* One name, said once: the glyph is `aria-hidden`, the word is the
            accessible text. `gap-2` rather than the strip's `gap-4`, so the two
            read as one lockup instead of as two items in the list of links.

            The glyph waits for `sm`. This strip already scrolls at 320px, and
            21px of mark bought nothing there while pushing `Settings` further
            out of reach — measured, the nav's overflow went 34px -> 56px. */}
        <span className="flex shrink-0 items-center gap-2">
          <Mark className="hidden sm:block" />
          <span className="font-mono text-title text-fg">prq</span>
        </span>
        <ul className="flex h-full items-center gap-1">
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
                    "inline-flex h-8 items-center rounded-md bg-surface-raised px-3 text-chip text-fg",
                }}
                inactiveProps={{
                  className:
                    "inline-flex h-8 items-center rounded-md px-3 text-chip text-fg-muted hover:bg-surface hover:text-fg",
                }}
              >
                {tab.label}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
