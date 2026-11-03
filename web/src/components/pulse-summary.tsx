/** Changes among visible rows, plus departures that no longer have a board row. */

import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import type { Change } from "../../../src/changes";
import type { PullRequest } from "../../../src/domain";
import { ChangeSentences } from "./change";
import { OpenOnForge, RowIdentity, RowMeta } from "./row";
import { PR_ROW_BODY } from "./system";

export function PulseSummary({
  prs,
  changes,
  changesByPr,
  selectedId,
  now,
  filtered = false,
}: {
  prs: PullRequest[];
  changes: Change[];
  changesByPr: Map<string, Change[]>;
  selectedId: string | null;
  now: Date;
  filtered?: boolean;
}) {
  const moved = useMemo(
    () => prs.filter((pr) => (changesByPr.get(pr.id)?.length ?? 0) > 0),
    [prs, changesByPr],
  );
  const { departed, gone } = useMemo(() => {
    const departed = changes.filter((change) => change.kind === "left");
    const gone = [...new Set(
      departed.map((change) => change.from).filter((repo): repo is string => repo !== null),
    )];
    return { departed, gone };
  }, [changes]);

  const departures = departed.length > 0 && (
    <p className="text-meta text-fg-muted [overflow-wrap:anywhere]">
      {departed.length} left the board{gone.length > 0 ? `: ${gone.join(", ")}` : "."}
    </p>
  );

  if (moved.length === 0) {
    return (
      <div role="status" className="space-y-1 border-b border-border-muted py-2 text-meta text-fg-muted">
        <p>{filtered
          ? "No matching pull requests changed since the last sync."
          : departed.length > 0
            ? "No open pull requests changed since the last sync."
            : "No changes since the last sync."}</p>
        {departures}
      </div>
    );
  }

  return (
    <section aria-labelledby="pulse-heading" className="shrink-0">
      {/* Keep the summary aligned with the board rows. */}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3">
        <h2 id="pulse-heading" className="text-group text-fg">
          {moved.length} {filtered ? "matching pull requests changed" : "changed"} since the last sync
        </h2>
        {departures}
      </div>

      {/* State transitions above; current state in the board below. */}
        <ul className="border-y border-border-muted">
          {moved.map((pr) => (
            <li key={pr.id}>
              <PulseRow
                pr={pr}
                changes={changesByPr.get(pr.id) ?? []}
                selected={pr.id === selectedId}
                now={now}
              />
            </li>
          ))}
        </ul>
    </section>
  );
}

/**
 * The column order is the board row's, deliberately: identity, then title, then
 * the badges, then the age, then the forge arrow. Scanning down the page the eye
 * keeps one set of columns instead of learning a second set halfway through —
 * and, just as importantly, one set of *targets*: the body opens the detail
 * drawer and the arrow leaves for the forge, exactly as it does below.
 *
 * Making these rows look like board rows without making them behave like board
 * rows would have been the worse outcome of the two. Before this, the title here
 * was an outbound link while the identical-looking title below opened a drawer.
 *
 * The 2px attention edge is the same one the board gives a row that moved, which
 * is what ties the panel to the list: these are those rows, gathered. The tint
 * that goes with it on the board is left off — up here every row has moved, so
 * the tint would carry no information and eight of them is a block of colour.
 */
function PulseRow({
  pr,
  changes,
  selected,
  now,
}: {
  pr: PullRequest;
  changes: Change[];
  selected: boolean;
  now: Date;
}) {
  return (
    <div
      /* The separator earns its pixel only below `lg`, where the row wraps onto
         two lines and the next row's identity column lands directly under this
         one's badges. From `lg` up the 40px rhythm does the work, and a hairline
         under every row made this panel a different kind of table from the list
         it summarises. */
      className={`flex items-stretch border-b border-l-2 border-border-muted transition-colors lg:border-b-0 ${
        selected ? "border-l-accent bg-accent/10" : "border-l-attention/70"
      }`}
    >
      <Link
        to="/"
        search={(prev) => ({
          q: prev.q,
          flat: prev.flat,
          changed: prev.changed,
          prov: prev.prov,
          nodraft: prev.nodraft,
          variant: prev.variant,
          pr: selected ? undefined : pr.id,
        })}
        resetScroll={false}
        aria-current={selected ? "true" : undefined}
        className={`${PR_ROW_BODY} ${
          selected ? "hover:bg-accent/15" : "hover:bg-surface"
        }`}
      >
        <RowIdentity pr={pr} />

        {/* `shrink` without grow, so the slack goes to the gap after the badges
            rather than between the title and the thing describing it. */}
        <span className="flex w-full min-w-0 shrink items-baseline gap-2 lg:w-auto">
          {pr.draft && (
            <span className="shrink-0 text-chip tracking-wide text-fg-muted uppercase">draft</span>
          )}
          <span className="min-w-0 text-body text-fg [overflow-wrap:anywhere] lg:truncate">{pr.title}</span>
        </span>

        {/* The one deliberate difference from a board row: what changed, where a
            board row carries what it currently is. */}
        <span className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-1.5 lg:mr-auto">
          <ChangeSentences changes={changes} />
        </span>

        <RowMeta pr={pr} now={now} />
      </Link>

      <OpenOnForge pr={pr} />
    </div>
  );
}
