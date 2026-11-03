/**
 * When each forge's board was last synced, on every page.
 *
 * Per forge, never collapsed into one age. The board's own summary used to say
 * `synced 68d ago` for a GitHub board synced that morning: it showed the
 * *oldest* baseline, and GitLab's had not moved since its credential expired.
 * Both facts matter, so both are shown.
 *
 * The age ticks. A page left open over lunch must not keep saying "2m ago".
 */

import { useEffect, useState } from "react";
import type { Provider } from "../../../src/domain";
import { relativeAge } from "../../../src/render";
import type { SyncStatus } from "../server/board";

/** Past this, a board no longer describes "now", and is marked as such. */
const STALE_MS = 24 * 60 * 60 * 1000;
/** `relativeAge` counts whole minutes, so twice a minute is enough. */
const TICK_MS = 30_000;

const FORGE: Record<Provider, string> = { github: "GitHub", gitlab: "GitLab" };

const ABSOLUTE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/**
 * The server's clock for the first render, so hydration matches, then the
 * browser's. Reset whenever the loader hands over a new reading.
 */
function useNow(serverNow: string): Date {
  const [now, setNow] = useState(() => new Date(serverNow));
  useEffect(() => {
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), TICK_MS);
    return () => window.clearInterval(id);
  }, [serverNow]);
  return now;
}

export function SyncAges({ status, className = "" }: { status: SyncStatus; className?: string }) {
  const now = useNow(status.now);
  if (status.forges.length === 0) return null;
  // One forge needs no name; two need telling apart.
  const named = status.forges.length > 1;

  return (
    <span className={`items-center gap-3 text-meta text-fg-muted ${className}`}>
      <span>Last sync</span>
      {status.forges.map(({ provider, at }) => {
        const stale = at === null || now.getTime() - new Date(at).getTime() > STALE_MS;
        const age = at === null ? null : relativeAge(at, now);
        return (
          <span
            key={provider}
            suppressHydrationWarning
            title={
              at === null
                ? `${FORGE[provider]} has never been synced`
                : `${FORGE[provider]} synced ${ABSOLUTE.format(new Date(at))}${
                    stale ? " — over a day old; Sync on the board refreshes it" : ""
                  }`
            }
            className={`inline-flex items-center gap-1.5 ${stale ? "text-attention" : ""}`}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${stale ? "bg-attention" : "bg-success"}`}
            />
            {named && <span className={stale ? "" : "text-fg"}>{FORGE[provider]}</span>}
            {at === null ? (
              "never"
            ) : (
              <time dateTime={at} suppressHydrationWarning className="font-mono text-num">
                {age === "0m" ? "just now" : `${age} ago`}
              </time>
            )}
            {stale && <span className="sr-only">, stale</span>}
          </span>
        );
      })}
    </span>
  );
}
