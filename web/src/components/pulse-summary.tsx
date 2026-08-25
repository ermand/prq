import { label, type Change } from "../../../src/changes";
import type { PullRequest } from "../../../src/domain";
import { PAGE_FRAME } from "./system";
import { Badge, checksBadge, mergeBadge, RepoPath, verdictBadge } from "./ui";

export function ChangeBadges({ pr, changes }: { pr: PullRequest; changes: Change[] }) {
  const verdict = verdictBadge(pr.verdict);
  const checks = checksBadge(pr.checks);
  const merge = mergeBadge(pr.merge);

  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {pr.draft && <Badge>draft</Badge>}
      {verdict && <Badge tone={verdict.tone}>{verdict.text}</Badge>}
      {checks && <Badge tone={checks.tone}>{checks.text}</Badge>}
      {merge && <Badge tone={merge.tone}>{merge.text}</Badge>}
      {changes.map((change) => (
        <Badge key={change.kind} tone="urgent">
          {label(change.kind)}
        </Badge>
      ))}
    </span>
  );
}

export function PulseSummary({
  prs,
  changes,
  changesByPr,
}: {
  prs: PullRequest[];
  changes: Change[];
  changesByPr: Map<string, Change[]>;
}) {
  const moved = prs.filter((pr) => (changesByPr.get(pr.id)?.length ?? 0) > 0);
  const departed = changes.filter((change) => change.kind === "left");

  return (
    <section className="shrink-0 border-b border-border-muted">
      <div className={`${PAGE_FRAME} py-6`}>
        <p className="text-label tracking-wide text-fg-muted uppercase">since last sync</p>
        <h2 className="mt-1 text-title text-fg">
          {moved.length === 0
            ? "Nothing moved"
            : `${moved.length} pull request${moved.length === 1 ? "" : "s"} moved`}
        </h2>
        <p className="mt-1 max-w-xl text-body text-fg-muted">
          The rest of the board is inventory. This is the diff you opened the tool for.
        </p>
      </div>
      {departed.length > 0 && (
        <p className={`${PAGE_FRAME} border-y border-border-muted py-2 text-body text-fg-muted`}>
          {departed.length} left the set
          {" — "}
          {[...new Set(departed.map((change) => change.from).filter((repo): repo is string => repo !== null))].join(", ")}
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
              {pr.url === null ? (
                <span className="min-w-0 flex-1 truncate text-body text-fg">{pr.title}</span>
              ) : (
                <a
                  href={pr.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  aria-label={`Open ${pr.repo}#${pr.number} on ${pr.provider === "gitlab" ? "GitLab" : "GitHub"}`}
                  className="min-w-0 flex-1 truncate text-body text-fg hover:text-accent focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {pr.title}
                </a>
              )}
              <RepoPath path={pr.repo} className="text-meta" />
              <span className="font-mono text-meta text-fg-muted">#{pr.number}</span>
              <ChangeBadges pr={pr} changes={changesByPr.get(pr.id) ?? []} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
