/**
 * PROTOTYPE — throwaway.
 * Question: the project name already opens prq. How does a second target —
 * the forge — sit on the same row without nested links?
 *
 * On `/people?id=` via `?variant=`:
 *   A Edge — ↗ at the row edge (the board's pattern). Name still opens prq.
 *   B Name — the path is the forge link; a "prq" chip opens the dashboard.
 *   C Verbs — two words, no overlay: "dashboard" and "GitHub" / "GitLab".
 */

import { Link } from "@tanstack/react-router";
import { safeUrl, type Provider } from "../../../src/domain";
import type { PersonInsight } from "../../../src/insights";
import { providerLabel, RepoPath } from "./ui";
import { SUBTABLE_ROW } from "./system";

export const FORGE_VARIANTS = [
  { key: "A", name: "Edge ↗" },
  { key: "B", name: "Name is forge" },
  { key: "C", name: "Two verbs" },
] as const;

export function forgeRepoUrl(provider: Provider, repo: string): string | null {
  const host = provider === "gitlab" ? "https://gitlab.com" : "https://github.com";
  return safeUrl(`${host}/${repo}`);
}

const FORGE: Record<Provider, string> = { github: "GitHub", gitlab: "GitLab" };

const num = (n: number) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");

function Counts({
  repo,
  cells = false,
}: {
  repo: PersonInsight["repos"][number];
  cells?: boolean;
}) {
  return (
    <>
      <span role={cells ? "cell" : undefined} className="w-16 shrink-0 text-right font-mono text-num text-fg">{num(repo.opened)}</span>
      <span role={cells ? "cell" : undefined} className="w-16 shrink-0 text-right font-mono text-num text-fg-muted">{num(repo.merged)}</span>
      <span role={cells ? "cell" : undefined} className="w-16 shrink-0 text-right font-mono text-num text-fg-muted">{num(repo.closed)}</span>
      <span role={cells ? "cell" : undefined} className="w-16 shrink-0 text-right font-mono text-num text-accent">
        {repo.reviews === 0 ? "—" : num(repo.reviews)}
      </span>
      <span role={cells ? "cell" : undefined} className="w-20 shrink-0 text-right font-mono text-num text-success">{num(repo.additions)}</span>
      <span role={cells ? "cell" : undefined} className="w-20 shrink-0 text-right font-mono text-num text-danger">{num(repo.deletions)}</span>
    </>
  );
}

function Head() {
  return (
    <div
      role="row"
      className="flex items-center gap-3 border-b border-border-muted pb-1 text-label tracking-wide text-fg-muted uppercase"
    >
      <span role="columnheader" className="min-w-0 flex-1">project</span>
      <span role="columnheader" className="w-16 shrink-0 text-right">opened</span>
      <span role="columnheader" className="w-16 shrink-0 text-right">merged</span>
      <span role="columnheader" className="w-16 shrink-0 text-right">closed</span>
      <span role="columnheader" className="w-16 shrink-0 text-right">reviews</span>
      <span role="columnheader" className="w-20 shrink-0 text-right">+lines</span>
      <span role="columnheader" className="w-20 shrink-0 text-right">−lines</span>
      <span role="columnheader" className="relative w-11 shrink-0"><span className="sr-only">Open on forge</span></span>
    </div>
  );
}

function ForgeEdge({ provider, repo }: { provider: Provider; repo: string }) {
  const href = forgeRepoUrl(provider, repo);
  const where = `${repo} on ${FORGE[provider]}`;
  if (href === null) {
    return (
      <span className="flex w-11 shrink-0 items-center justify-center text-fg-subtle" title="no usable https url">
        ✕
      </span>
    );
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      title={`Open ${where}`}
      aria-label={`Open ${where}`}
      className="relative z-10 flex w-11 shrink-0 items-center justify-center border-l border-border-muted text-fg-muted hover:bg-accent/20 hover:text-accent"
    >
      <span aria-hidden="true">↗</span>
    </a>
  );
}

/** A — name opens prq; ↗ opens the forge. */
export function ForgeVariantA({ person }: { person: PersonInsight }) {
  return (
    <div className="mt-4 overflow-x-auto">
    <div role="table" aria-label="Projects this person worked on" className="min-w-[48rem]">
      <Head />
      <ul role="presentation">
        {person.repos.map((repo) => (
          <li role="presentation" key={`${repo.provider}:${repo.repo}`}>
            <div
              role="row"
              className={`${SUBTABLE_ROW} relative flex items-center gap-3 border-b border-border-muted hover:bg-surface`}
            >
              <span role="cell" className="pointer-events-none flex min-w-0 flex-1 items-center gap-1.5">
                <Link
                  to="/repos"
                  search={{ r: `${repo.provider}:${repo.repo}` }}
                  aria-label={`Open ${repo.provider}:${repo.repo} in prq`}
                  className="pointer-events-auto absolute inset-y-0 left-0 right-11"
                />
                <span className="font-mono text-meta text-fg-subtle">{providerLabel(repo.provider)}</span>
                <RepoPath path={repo.repo} />
              </span>
              <Counts repo={repo} cells />
              <span role="cell" className="flex w-11 shrink-0">
                <ForgeEdge provider={repo.provider} repo={repo.repo} />
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
    </div>
  );
}

/** B — the path is the forge; a chip opens prq. */
export function ForgeVariantB({ person }: { person: PersonInsight }) {
  return (
    <div className="mt-4">
      <ul>
        {person.repos.map((repo) => {
          const href = forgeRepoUrl(repo.provider, repo.repo);
          return (
            <li
              key={`${repo.provider}:${repo.repo}`}
              className={`${SUBTABLE_ROW} flex items-center gap-3 border-b border-border-muted`}
            >
              {href === null ? (
                <span className="min-w-0 flex-1 truncate text-body text-fg-subtle">{repo.repo}</span>
              ) : (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="flex min-w-0 flex-1 items-baseline gap-1.5 text-fg hover:text-accent"
                >
                  <span className="font-mono text-meta text-fg-subtle">{providerLabel(repo.provider)}</span>
                  <RepoPath path={repo.repo} />
                </a>
              )}
              <Link
                to="/repos"
                search={{ r: `${repo.provider}:${repo.repo}` }}
                className="shrink-0 text-chip text-fg-muted hover:text-accent"
              >
                prq
              </Link>
              <Counts repo={repo} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** C — two verbs, no overlay. */
export function ForgeVariantC({ person }: { person: PersonInsight }) {
  return (
    <div className="mt-4">
      <ul>
        {person.repos.map((repo) => {
          const href = forgeRepoUrl(repo.provider, repo.repo);
          return (
            <li
              key={`${repo.provider}:${repo.repo}`}
              className={`${SUBTABLE_ROW} flex items-center gap-3 border-b border-border-muted`}
            >
              <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                <span className="font-mono text-meta text-fg-subtle">{providerLabel(repo.provider)}</span>
                <RepoPath path={repo.repo} />
              </span>
              <Link
                to="/repos"
                search={{ r: `${repo.provider}:${repo.repo}` }}
                className="shrink-0 text-chip text-fg-muted hover:text-accent"
              >
                dashboard
              </Link>
              {href === null ? (
                <span className="shrink-0 text-chip text-fg-subtle">no link</span>
              ) : (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="shrink-0 text-chip text-accent hover:text-fg"
                >
                  {FORGE[repo.provider]}
                </a>
              )}
              <Counts repo={repo} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
