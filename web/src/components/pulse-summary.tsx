import { useId, useState } from "react";
import { label, type Change } from "../../../src/changes";
import type { PullRequest } from "../../../src/domain";
import { PAGE_FRAME } from "./system";
import { Badge, Button, checksBadge, mergeBadge, RepoPath, verdictBadge } from "./ui";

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
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();

  if (moved.length === 0 && departed.length === 0) return null;

  return (
    <section className="shrink-0 border-b border-border-muted">
      <div className={`${PAGE_FRAME} py-2`}>
        <Button
          variant="ghost"
          size="toolbar"
          className="gap-2"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={() => setExpanded((value) => !value)}
        >
          <span>since last sync</span>
          <span className="font-mono text-num text-fg">
            {moved.length} moved
            {departed.length > 0 && ` · ${departed.length} departed`}
          </span>
        </Button>
      </div>
      {expanded && (
        <div id={contentId}>
          {departed.length > 0 && (
            <p className={`${PAGE_FRAME} border-t border-border-muted py-2 text-body text-fg-muted`}>
              {departed.length} left the set
              {" — "}
              {[...new Set(departed.map((change) => change.from).filter((repo): repo is string => repo !== null))].join(", ")}
            </p>
          )}
          {moved.length > 0 && (
            <ul className="border-t border-border-muted">
              {moved.map((pr) => (
                <li
                  key={pr.id}
                  className={`${PAGE_FRAME} flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border-muted py-3 last:border-b-0`}
                >
                  <span className="min-w-0 flex-1 truncate text-body text-fg">{pr.title}</span>
                  <RepoPath path={pr.repo} className="text-meta" />
                  <span className="font-mono text-meta text-fg-muted">#{pr.number}</span>
                  <ChangeBadges pr={pr} changes={changesByPr.get(pr.id) ?? []} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
