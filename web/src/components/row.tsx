/**
 * One PR, as a row.
 *
 * A single line of aligned columns rather than a stacked block. Stacked, a wide
 * screen put a title and its own age a thousand pixels apart and spent the
 * middle on nothing; in columns the width goes to the title, everything else
 * lines up vertically, and a row costs one line instead of three.
 *
 * Below `lg` the flex container wraps, so the same markup degrades to the
 * stacked form on a narrow window without a second layout to maintain.
 *
 * Two targets that do not overlap: the body selects the row and opens the detail
 * panel, and the arrow at the right edge leaves for the forge. prq never acts on
 * a PR, so "open this somewhere that can" is the only outbound verb — and it
 * gets a permanent, predictable hit area rather than hiding behind a hover.
 *
 * The two cannot be nested. An `<a href>` inside a router `<Link>` is a nested
 * anchor, which is invalid HTML, so they sit side by side inside the row.
 */

import { TABLE_ROW } from "./system";
import { Link } from "@tanstack/react-router";
import { label, type Change } from "../../../src/changes";
import type { PullRequest } from "../../../src/domain";
import { relativeAge } from "../../../src/render";
import {
  Badge,
  checksBadge,
  mergeBadge,
  providerLabel,
  RepoPath,
  verdictBadge,
} from "./ui";

const FORGE: Record<PullRequest["provider"], string> = {
  github: "GitHub",
  gitlab: "GitLab",
};

export function boardRowId(prId: string): string {
  return `prq-row-${prId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

export function Row({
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
  const verdict = verdictBadge(pr.verdict);
  const checks = checksBadge(pr.checks);
  const merge = mergeBadge(pr.merge);
  const moved = changes.length > 0;

  return (
    <div
      id={boardRowId(pr.id)}
      className={`flex scroll-mt-8 items-stretch border-l-2 transition-colors ${
        selected
          ? "border-l-accent bg-accent/10"
          : moved
            ? "border-l-attention/70 bg-attention/[0.04]"
            : "border-l-transparent"
      }`}
    >
      <Link
        to="/"
        search={(prev) => ({
          // Restate every board filter. Spreading `prev` used to drop `changed`
          // / `prov` / `nodraft` because this callback only named three keys —
          // selecting a row silently cleared the toolbar.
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
        {/* Fixed column so the numbers line up down the list.

            The path sits in its own clipping box with the number *outside* it:
            a long single-segment repo used to overflow the column and shunt
            `#22` straight into the title with no gap.

            Within that box the prefix gives way first and the last segment is
            kept, because cutting from the right gave `…/kesh/k…` — losing
            exactly the part that tells `kesh-back` from `kesh-front`. */}
        <span
          title={pr.repo}
          className="flex shrink-0 items-baseline gap-1.5 font-mono text-meta text-fg-muted lg:w-[14rem]"
        >
          <span className="shrink-0 text-fg-subtle">
            {providerLabel(pr.provider)}
          </span>
          <RepoPath path={pr.repo} className="min-w-0 shrink text-meta" />
          <span className="shrink-0 text-fg-muted">#{pr.number}</span>
        </span>

        {/* `shrink` without grow. As `flex-1` the title absorbed all the slack
            and shoved the badges over beside the age, so on a 3000px screen the
            badges describing a PR sat a thousand pixels from its title. */}
        <span className="flex min-w-0 shrink items-baseline gap-2">
          {pr.draft && (
            <span className="shrink-0 text-chip tracking-wide text-fg-muted uppercase">
              draft
            </span>
          )}
          <span className="truncate text-body text-fg">{pr.title}</span>
        </span>

        <span className="flex shrink-0 flex-wrap items-center gap-1.5 lg:mr-auto">
          {verdict && <Badge tone={verdict.tone}>{verdict.text}</Badge>}
          {checks && <Badge tone={checks.tone}>{checks.text}</Badge>}
          {merge && <Badge tone={merge.tone}>{merge.text}</Badge>}
          {pr.viaCodeOwners && (
            <Badge tone="mute" title="Requested via CODEOWNERS, not by name">
              codeowners
            </Badge>
          )}
          {pr.stacks.map((stack) => (
            <Badge
              key={stack.id}
              tone="info"
              title={
                stack.precision === "approximate"
                  ? "Stack position is approximate on this provider"
                  : undefined
              }
            >
              stack {stack.position}/{stack.size}
              {stack.precision === "approximate" && "~"}
            </Badge>
          ))}
          {pr.otherReviews > 0 && (
            <Badge tone="mute" title={`${pr.otherReviews} opinionated review(s)`}>
              +{pr.otherReviews}
            </Badge>
          )}
          {changes.map((change) => (
            <Badge key={change.kind} tone="urgent">
              {label(change.kind)}
            </Badge>
          ))}
        </span>

        <span className="w-11 shrink-0 text-right font-mono text-meta text-fg-muted">
          {relativeAge(pr.updatedAt, now)}
        </span>
        {/* First thing to go when the window is narrow: the author matters least
            of the three, and the detail panel always has it. */}
        <span className="hidden w-28 shrink-0 truncate text-right text-meta text-fg-muted xl:block">
          {pr.author}
        </span>
      </Link>

      <OpenOnForge pr={pr} />
    </div>
  );
}

/**
 * A real anchor, so middle-click and cmd-click open a background tab and the
 * browser's own "copy link address" works — which is why this is not a button
 * with an onClick.
 */
function OpenOnForge({ pr }: { pr: PullRequest }) {
  const where = `${pr.repo}#${pr.number} on ${FORGE[pr.provider]}`;

  if (pr.url === null) {
    // `safeUrl` rejected what the API returned. A dead control would be worse
    // than saying so.
    return (
      <span
        title={`No usable link for ${where} — the API returned an address that was not https`}
        className="flex w-11 shrink-0 items-center justify-center border-l border-border-muted text-fg-subtle"
      >
        <span aria-hidden="true">✕</span>
        <span className="sr-only">No usable link</span>
      </span>
    );
  }

  return (
    <a
      href={pr.url}
      target="_blank"
      rel="noreferrer noopener"
      title={`Open ${where}`}
      aria-label={`Open ${where}`}
      className="flex w-11 shrink-0 items-center justify-center border-l border-border-muted text-fg-muted transition-colors hover:bg-accent/20 hover:text-accent focus-visible:bg-accent/20 focus-visible:text-accent"
    >
      <span aria-hidden="true" className="text-body leading-none">
        ↗
      </span>
    </a>
  );
}
