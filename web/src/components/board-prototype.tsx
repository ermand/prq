/**
 * PROTOTYPE — throwaway. Question: what should prq's board become next?
 *
 * Three bets, switchable via `?variant=` on `/`:
 *   A Scan  — today's inventory list (the production board).
 *   B Inbox — one "do this now"; everything else is a queue.
 *   C Pulse — what moved since sync is the page; the rest is quiet.
 *
 * Read-only. Skip/snooze lives in memory. Do not fold this in as-is.
 */

import { useState } from "react";
import type { Change } from "../../../src/changes";
import {
  BUCKETS,
  bucketOf,
  type BucketId,
  type PullRequest,
} from "../../../src/domain";
import { relativeAge } from "../../../src/render";
import { ChangeBadges } from "./pulse-summary";
import { PAGE_FRAME } from "./system";
import { Button, RepoPath } from "./ui";

const WHY: Record<BucketId, string> = {
  1: "They asked you to look. This is the queue.",
  2: "You requested changes, then the head moved.",
  3: "Approved, green, yours — land it or it rots.",
  4: "Yours, and something is wrong: review, CI, or merge.",
  5: "Yours, waiting on someone else.",
  6: "You blocked it. Nothing has moved.",
  7: "Ambient — on the board because it once concerned you.",
};

function order(prs: PullRequest[]): PullRequest[] {
  return [...prs].sort((a, b) => bucketOf(a) - bucketOf(b) || b.updatedAt.localeCompare(a.updatedAt));
}


function Forge({ pr }: { pr: PullRequest }) {
  if (pr.url === null) {
    return <span className="text-body text-fg-subtle">no usable link</span>;
  }
  return (
    <a
      href={pr.url}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex h-8 items-center rounded-md bg-accent-emphasis px-3 text-chip text-white hover:bg-accent hover:text-canvas"
    >
      open on forge
    </a>
  );
}

/** B — Inbox. One PR is the page. */
export function VariantB({
  prs,
  changesByPr,
  now,
}: {
  prs: PullRequest[];
  changesByPr: Map<string, Change[]>;
  now: Date;
}) {
  const [skipped, setSkipped] = useState<string[]>([]);
  const ranked = order(prs).filter((pr) => !skipped.includes(pr.id));
  const hero = ranked[0] ?? null;
  const queue = ranked.slice(1);
  const bucket = hero === null ? null : BUCKETS.find((b) => b.id === bucketOf(hero));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <p className={`${PAGE_FRAME} pt-3 font-mono text-meta text-fg-subtle`}>
        state hero={hero?.id ?? "none"} queue={queue.length} skipped={skipped.length}
      </p>
      {hero === null ? (
        <p className={`${PAGE_FRAME} py-8 text-body text-fg-muted`}>Inbox empty.</p>
      ) : (
        <section className={`${PAGE_FRAME} py-6`}>
          <p className="text-label tracking-wide text-fg-muted uppercase">
            now · {bucket?.label}
          </p>
          <h2 className="mt-2 max-w-3xl text-title text-fg">{hero.title}</h2>
          <div className="mt-2 flex flex-wrap items-baseline gap-3 font-mono text-meta text-fg-muted">
            <RepoPath path={hero.repo} className="text-meta" />
            <span>#{hero.number}</span>
            <span>{hero.author}</span>
            <span>{relativeAge(hero.updatedAt, now)}</span>
          </div>
          <p className="mt-3 max-w-xl text-body text-fg-muted">{WHY[bucketOf(hero)]}</p>
          <div className="mt-3">
            <ChangeBadges pr={hero} changes={changesByPr.get(hero.id) ?? []} />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Forge pr={hero} />
            {queue.length > 0 && (
              <Button
                onClick={() => setSkipped((ids) => [...ids, hero.id])}
              >
                skip
              </Button>
            )}
            {skipped.length > 0 && (
              <Button variant="ghost" onClick={() => setSkipped([])}>
                restore skipped
              </Button>
            )}
          </div>
        </section>
      )}
      {queue.length > 0 && (
        <section className="border-t border-border-muted">
          <p className={`${PAGE_FRAME} py-2 text-label tracking-wide text-fg-muted uppercase`}>
            queue · {queue.length}
          </p>
          <ul>
            {queue.map((pr) => (
              <li
                key={pr.id}
                className={`${PAGE_FRAME} flex min-h-10 items-baseline gap-3 border-b border-border-muted py-2`}
              >
                <span className="w-36 shrink-0 truncate text-meta text-fg-muted">
                  {BUCKETS.find((b) => b.id === bucketOf(pr))?.label}
                </span>
                <span className="min-w-0 flex-1 truncate text-body text-fg">{pr.title}</span>
                <span className="shrink-0 font-mono text-meta text-fg-muted">
                  {relativeAge(pr.updatedAt, now)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** C — Pulse. What moved is the page. */
export function VariantC({
  prs,
  changes,
  changesByPr,
  now,
}: {
  prs: PullRequest[];
  changes: Change[];
  changesByPr: Map<string, Change[]>;
  now: Date;
}) {
  const moved = prs.filter((pr) => (changesByPr.get(pr.id)?.length ?? 0) > 0);
  const quiet = prs.filter((pr) => (changesByPr.get(pr.id)?.length ?? 0) === 0);
  const departed = changes.filter((c) => c.kind === "left");
  const [showQuiet, setShowQuiet] = useState(false);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <p className={`${PAGE_FRAME} pt-3 font-mono text-meta text-fg-subtle`}>
        state moved={moved.length} quiet={quiet.length} departed={departed.length} showQuiet=
        {String(showQuiet)}
      </p>
      <section className={`${PAGE_FRAME} py-6`}>
        <p className="text-label tracking-wide text-fg-muted uppercase">since last sync</p>
        <h2 className="mt-1 text-title text-fg">
          {moved.length === 0 ? "Nothing moved" : `${moved.length} pull request${moved.length === 1 ? "" : "s"} moved`}
        </h2>
        <p className="mt-1 max-w-xl text-body text-fg-muted">
          The rest of the board is inventory. This is the diff you opened the tool for.
        </p>
      </section>
      {departed.length > 0 && (
        <p className={`${PAGE_FRAME} border-y border-border-muted py-2 text-body text-fg-muted`}>
          {departed.length} left the set
          {" — "}
          {[...new Set(departed.map((c) => c.from).filter(Boolean))].join(", ")}
        </p>
      )}
      {moved.length === 0 ? (
        <p className={`${PAGE_FRAME} py-8 text-body text-fg-muted`}>
          Sync again to get a diff. Until then there is nothing to pulse.
        </p>
      ) : (
        <ul>
          {moved.map((pr) => (
            <li
              key={pr.id}
              className={`${PAGE_FRAME} flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border-muted py-3`}
            >
              <span className="min-w-0 flex-1 truncate text-body text-fg">{pr.title}</span>
              <RepoPath path={pr.repo} className="text-meta" />
              <span className="font-mono text-meta text-fg-muted">#{pr.number}</span>
              <ChangeBadges pr={pr} changes={changesByPr.get(pr.id) ?? []} />
            </li>
          ))}
        </ul>
      )}
      {quiet.length > 0 && (
        <section className="border-t border-border-muted">
          <div className={`${PAGE_FRAME} flex items-center py-2`}>
            <p className="text-label tracking-wide text-fg-muted uppercase">
              quiet · {quiet.length}
            </p>
            <Button variant="ghost" className="ml-auto" onClick={() => setShowQuiet((v) => !v)}>
              {showQuiet ? "hide" : "show"}
            </Button>
          </div>
          {showQuiet && (
            <ul>
              {quiet.map((pr) => (
                <li
                  key={pr.id}
                  className={`${PAGE_FRAME} flex min-h-10 items-baseline gap-3 border-b border-border-muted py-2 text-fg-muted`}
                >
                  <span className="min-w-0 flex-1 truncate text-body">{pr.title}</span>
                  <span className="font-mono text-meta">
                    {relativeAge(pr.updatedAt, now)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
