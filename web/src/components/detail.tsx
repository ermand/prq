/**
 * The detail panel — the thing a terminal row has no room for.
 *
 * Everything here is already in the store; none of it costs a request. The panel
 * exists because 80 columns forced the TUI to choose between the title and the
 * evidence, and a browser does not have to choose.
 */

import { Link } from "@tanstack/react-router";
import type { Change } from "../../../src/changes";
import { describe as describeChange, interesting } from "./change";
import { BUCKETS, bucketOf, type PullRequest } from "../../../src/domain";
import { relativeAge } from "../../../src/render";
import { Badge, Button, providerLabel } from "./ui";

const STANDING: Record<PullRequest["standing"], string> = {
  mine: "I opened it",
  "awaiting-me": "waiting on my review",
  "i-requested-changes": "I requested changes",
  "i-approved": "I approved it",
  "i-commented": "I commented",
  "not-involved": "not involved",
};

export function Detail({
  pr,
  changes,
  now,
  onClose,
}: {
  pr: PullRequest;
  changes: Change[];
  now: Date;
  onClose?: () => void;
}) {
  const bucket = BUCKETS.find((b) => b.id === bucketOf(pr));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="border-b border-border-muted p-4">
        {/* The panel is the safe place to reach the dashboards. The row itself
            already carries two targets that must not overlap — select, and leave
            for the forge — and a third inside it would be a nested anchor. */}
        <div className="flex items-start gap-2">
          <div className="flex min-w-0 flex-1 items-baseline gap-2 font-mono text-meta text-fg-muted">
            <span className="shrink-0">{providerLabel(pr.provider)}</span>
            <Link
              to="/repos"
              search={{ r: `${pr.provider}:${pr.repo}` }}
              title="This project's history"
              className="min-w-0 [overflow-wrap:anywhere] hover:text-accent hover:underline"
            >
              {pr.repo}
            </Link>
            <span className="shrink-0 text-fg-muted">#{pr.number}</span>
          </div>
          {onClose !== undefined && (
            <Button variant="ghost" size="row" className="shrink-0" id="board-detail-close" onClick={onClose} aria-label="Close detail">
              Close
            </Button>
          )}
        </div>

        <h2 className="mt-2 text-title leading-snug text-fg [overflow-wrap:anywhere]">
          {pr.url === null ? pr.title : (
            <a
              href={pr.url}
              target="_blank"
              rel="noreferrer noopener"
              className="hover:text-accent hover:underline"
            >
              {pr.title}
              <span aria-hidden="true" className="ml-1.5 text-fg-muted">↗</span>
            </a>
          )}
        </h2>
        {pr.url === null && (
          <p className="mt-1 text-body text-danger">
            No usable link. The API returned an address that was not HTTPS.
          </p>
        )}

        <div className="mt-3 flex flex-wrap gap-1.5">
          {bucket && <Badge tone="info">{bucket.label}</Badge>}
          {pr.draft && <Badge tone="mute">draft</Badge>}
        </div>
      </div>

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 border-b border-border-muted p-4">
        <Field name="author">
          {pr.author === "" ? (
            <span className="text-fg-subtle">unknown</span>
          ) : (
            <Link
              to="/people"
              search={{ id: `${pr.provider}:${pr.author}` }}
              title="This person's profile"
              className="hover:text-accent hover:underline"
            >
              {pr.author}
            </Link>
          )}
        </Field>
        <Field name="standing">{STANDING[pr.standing]}</Field>
        <Field name="verdict">{pr.verdict.replace("-", " ")}</Field>
        <Field name="checks">{pr.checks}</Field>
        <Field name="merge">{pr.merge}</Field>
        <Field name="base">
          <span className="font-mono text-meta">{pr.baseRef}</span>
        </Field>
        <Field name="head">
          <span className="font-mono text-meta">{pr.headOid.slice(0, 12) || "—"}</span>
        </Field>
        <Field name="updated">{relativeAge(pr.updatedAt, now)}</Field>
        <Field name="opened">{relativeAge(pr.createdAt, now)}</Field>
        {pr.viaCodeOwners && <Field name="routed">via CODEOWNERS</Field>}
        {pr.otherReviews > 0 && (
          <Field name="others">{pr.otherReviews} opinionated review(s)</Field>
        )}
      </dl>

      {pr.staleBlock !== null && (
        <div className="border-b border-border-muted p-4">
          <h3 className="text-section text-fg-muted uppercase">
            My block
          </h3>
          <p className="mt-1.5 text-body text-fg">
            {pr.staleBlock.value
              ? "The head has moved since I requested changes — my objection may already be addressed."
              : "The head has not moved since I requested changes."}
            {pr.staleBlock.precision === "approximate" && (
              <span className="mt-1 block text-fg-muted">
                Approximate: this provider attaches no commit to a review, so it
                compares timestamps instead.
              </span>
            )}
          </p>
        </div>
      )}

      {pr.stacks.length > 0 && (
        <div className="border-b border-border-muted p-4">
          <h3 className="text-section text-fg-muted uppercase">
            Stacks
          </h3>
          <ul className="mt-2 space-y-1.5">
            {pr.stacks.map((stack) => (
              <li key={stack.id} className="flex items-center gap-2">
                <Badge tone="info">
                  {stack.position}/{stack.size}
                  {stack.precision === "approximate" && "~"}
                </Badge>
                <span className="min-w-0 font-mono text-meta text-fg-muted [overflow-wrap:anywhere]">
                  {stack.id}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="p-4">
        <h3 className="text-section text-fg-muted uppercase">
          Since the last sync
        </h3>
        {changes.length === 0 ? (
          <p className="mt-1.5 text-body text-fg-muted">Unchanged.</p>
        ) : (
          /* The sentence alone, not the marker as well. `new` beside "joined the
             board" is one fact printed twice; the marker exists for the dense
             board row, and this panel is the roomy surface. */
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {interesting(changes).map((change) => {
              const said = describeChange(change);
              return (
                <li key={change.kind}>
                  <Badge tone={said.tone} aria-label={said.spoken}>
                    {said.sentence}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function Field({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-label text-fg-muted">{name}</dt>
      <dd className="min-w-0 text-body text-fg [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}
