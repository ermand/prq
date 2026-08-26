/**
 * What moved since the last sync.
 *
 * Two things were wrong with it, both measured at 1440px rather than argued
 * about:
 *
 * - **It had its own geometry.** Rows were 48px against the board's 40px, and
 *   because the panel applied `PAGE_FRAME` *inside* the frame the board already
 *   sets, its content sat 16px in from the rows below it. Two rhythms and two
 *   left edges in one scrolling column.
 * - **The title was `flex-1`.** It absorbed 763px of a 1248px row and shoved the
 *   badges to the far right, leaving an 84px hole in the middle and growing on a
 *   wider screen — the exact failure `row.tsx` documents having already fixed
 *   for the board rows.
 *
 * So the row now borrows the board's column order and its `TABLE_ROW` rhythm: a
 * fixed identity column, then the title, then what changed, all of it aligned
 * with the list underneath. The one deliberate difference is the payload — a
 * board row shows *state*, this shows the *transition*, because that is the
 * question the panel exists to answer and the board rows below already answer
 * the other one.
 */

import { Link } from "@tanstack/react-router";
import type { Change } from "../../../src/changes";
import type { PullRequest } from "../../../src/domain";
import { ChangeSentences } from "./change";
import { OpenOnForge, RowIdentity, RowMeta } from "./row";
import { TABLE_ROW } from "./system";

export function PulseSummary({
  prs,
  changes,
  changesByPr,
  selectedId,
  now,
}: {
  prs: PullRequest[];
  changes: Change[];
  changesByPr: Map<string, Change[]>;
  selectedId: string | null;
  now: Date;
}) {
  const moved = prs.filter((pr) => (changesByPr.get(pr.id)?.length ?? 0) > 0);
  const departed = changes.filter((change) => change.kind === "left");
  const gone = [
    ...new Set(
      departed
        .map((change) => change.from)
        .filter((repo): repo is string => repo !== null),
    ),
  ];

  return (
    <section aria-labelledby="pulse-heading" className="shrink-0">
      {/* One block, one padding. The old header spent 121px on three lines, one
          of which was a sentence about the board rather than about the diff. */}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3">
        <h2 id="pulse-heading" className="text-group text-fg">
          {moved.length === 0
            ? "Nothing moved since the last sync"
            : `${moved.length} moved since the last sync`}
        </h2>
        {gone.length > 0 && (
          <p className="text-meta text-fg-muted">
            {departed.length} left the set — {gone.join(", ")}
          </p>
        )}
      </div>

      {moved.length === 0 ? (
        <p className="border-t border-border-muted py-3 text-body text-fg-muted">
          Sync again to get a diff. Everything below is inventory.
        </p>
      ) : (
        /* One rule above the group and one below it, rather than a hairline
           between every row: the board's own lists have no row separators, and
           eight of them here made this panel a different kind of table. */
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
      )}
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
        className={`${TABLE_ROW} flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 pl-3 lg:flex-nowrap ${
          selected ? "hover:bg-accent/15" : "hover:bg-surface"
        }`}
      >
        <RowIdentity pr={pr} />

        {/* `shrink` without grow, so the slack goes to the gap after the badges
            rather than between the title and the thing describing it. */}
        <span className="flex min-w-0 shrink items-baseline gap-2">
          {pr.draft && (
            <span className="shrink-0 text-chip tracking-wide text-fg-muted uppercase">draft</span>
          )}
          <span className="truncate text-body text-fg">{pr.title}</span>
        </span>

        {/* The one deliberate difference from a board row: what changed, where a
            board row carries what it currently is. */}
        <span className="flex shrink-0 flex-wrap items-center gap-1.5 lg:mr-auto">
          <ChangeSentences changes={changes} />
        </span>

        <RowMeta pr={pr} now={now} />
      </Link>

      <OpenOnForge pr={pr} />
    </div>
  );
}
