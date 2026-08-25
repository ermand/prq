/**
 * PROTOTYPE — throwaway.
 * Question: how should "who is on this project" and "which projects is this
 * person on" look, given we only have census history — not forge access lists.
 *
 * Same `?variant=` on `/repos?r=` and `/people?id=`:
 *   A Current — today's author / reviewer tables, and the profile project table.
 *   B Roster  — one list, role as writes / reviews / both.
 *   C Chips   — names (or projects) as pills; density over columns.
 */

import { Link, useSearch } from "@tanstack/react-router";
import { identityKey, isBot } from "../../../src/census";
import type { Provider } from "../../../src/domain";
import type { PersonInsight, RepoInsight } from "../../../src/insights";
import { Badge, Num, providerLabel, RepoPath } from "./ui";
import { TABLE_ROW } from "./system";

export const ACCESS_VARIANTS = [
  { key: "A", name: "Current" },
  { key: "B", name: "Roster" },
  { key: "C", name: "Chips" },
] as const;

export const ACCESS_NOTE =
  "Seen in stored history — they opened or reviewed a pull request here. Not forge access; prq does not fetch collaborator lists.";

type Role = "writes" | "reviews" | "both";

function roleOf(opened: number, reviews: number): Role {
  if (opened > 0 && reviews > 0) return "both";
  if (opened > 0) return "writes";
  return "reviews";
}

function RoleChip({ role }: { role: Role }) {
  if (role === "both") return <Badge tone="info">writes + reviews</Badge>;
  if (role === "writes") return <Badge tone="mute">writes</Badge>;
  return <Badge tone="mute">reviews</Badge>;
}

type Collab = {
  provider: Provider;
  username: string;
  opened: number;
  reviews: number;
};

export function collaborators(insight: RepoInsight): Collab[] {
  const map = new Map<string, Collab>();
  for (const a of insight.authors) {
    map.set(`${a.provider}:${a.username}`, {
      provider: a.provider,
      username: a.username,
      opened: a.opened,
      reviews: 0,
    });
  }
  for (const r of insight.reviewers) {
    const key = `${r.provider}:${r.username}`;
    const prev = map.get(key);
    if (prev) prev.reviews = r.total;
    else {
      map.set(key, {
        provider: r.provider,
        username: r.username,
        opened: 0,
        reviews: r.total,
      });
    }
  }
  return [...map.values()].sort(
    (a, b) => b.opened + b.reviews - (a.opened + a.reviews) || a.username.localeCompare(b.username),
  );
}

function protoVariant(v: unknown): "B" | "C" | undefined {
  return v === "B" || v === "C" ? v : undefined;
}

function personLink(provider: Provider, username: string, variant?: string) {
  return {
    to: "/people" as const,
    search: {
      id: identityKey(provider, username),
      variant: protoVariant(variant),
    },
  };
}

function repoLink(provider: Provider, repo: string, variant?: string) {
  return {
    to: "/repos" as const,
    search: {
      r: `${provider}:${repo}`,
      variant: protoVariant(variant),
    },
  };
}

/** B — one roster on a project. */
export function RepoRoster({ insight }: { insight: RepoInsight }) {
  const variant = useSearch({ from: "/repos" }).variant;
  const people = collaborators(insight);
  return (
    <div>
      <p className="mb-3 font-mono text-meta text-fg-subtle">
        state collaborators={people.length} variant=B
      </p>
      <p className="mb-3 max-w-xl text-body text-fg-muted">{ACCESS_NOTE}</p>
      <ul>
        {people.map((p) => (
          <li
            key={`${p.provider}:${p.username}`}
            className={`${TABLE_ROW} flex items-center gap-3 border-b border-border-muted`}
          >
            <Link
              {...personLink(p.provider, p.username, variant)}
              className="min-w-0 flex-1 truncate text-body text-fg hover:text-accent"
            >
              <span className="mr-1.5 font-mono text-meta text-fg-subtle">
                {providerLabel(p.provider)}
              </span>
              {p.username}
              {isBot(p.username) ? " · bot" : ""}
            </Link>
            <RoleChip role={roleOf(p.opened, p.reviews)} />
            <span className="w-16 text-right font-mono text-num text-fg">
              <Num value={p.opened} />
            </span>
            <span className="w-16 text-right font-mono text-num text-fg-muted">
              {p.reviews === 0 ? "—" : <Num value={p.reviews} />}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** C — chips on a project. */
export function RepoChips({ insight }: { insight: RepoInsight }) {
  const variant = useSearch({ from: "/repos" }).variant;
  const people = collaborators(insight);
  return (
    <div>
      <p className="mb-3 font-mono text-meta text-fg-subtle">
        state collaborators={people.length} variant=C
      </p>
      <p className="mb-3 max-w-xl text-body text-fg-muted">{ACCESS_NOTE}</p>
      <ul className="flex flex-wrap gap-2">
        {people.map((p) => (
          <li key={`${p.provider}:${p.username}`}>
            <Link
              {...personLink(p.provider, p.username, variant)}
              className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-chip text-fg hover:border-accent hover:text-accent"
            >
              <span className="font-mono text-fg-subtle">{providerLabel(p.provider)}</span>
              {p.username}
              <RoleChip role={roleOf(p.opened, p.reviews)} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** B — projects this person appears in, as access rather than a stats table. */
export function PersonRoster({ person }: { person: PersonInsight }) {
  const variant = useSearch({ from: "/people" }).variant;
  return (
    <div className="mt-4">
      <p className="mb-2 font-mono text-meta text-fg-subtle">
        state repos={person.repos.length} variant=B
      </p>
      <p className="mb-3 max-w-xl text-body text-fg-muted">{ACCESS_NOTE}</p>
      <ul>
        {person.repos.map((repo) => (
          <li
            key={`${repo.provider}:${repo.repo}`}
            className={`${TABLE_ROW} flex items-center gap-3 border-b border-border-muted`}
          >
            <Link
              {...repoLink(repo.provider, repo.repo, variant)}
              className="flex min-w-0 flex-1 items-baseline gap-1.5 hover:text-accent"
            >
              <span className="font-mono text-meta text-fg-subtle">
                {providerLabel(repo.provider)}
              </span>
              <RepoPath path={repo.repo} />
            </Link>
            <RoleChip role={roleOf(repo.opened, repo.reviews)} />
            <span className="w-16 text-right font-mono text-num text-fg">
              <Num value={repo.opened} />
            </span>
            <span className="w-16 text-right font-mono text-num text-fg-muted">
              {repo.reviews === 0 ? "—" : <Num value={repo.reviews} />}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** C — project chips on a person. */
export function PersonChips({ person }: { person: PersonInsight }) {
  const variant = useSearch({ from: "/people" }).variant;
  return (
    <div className="mt-4">
      <p className="mb-2 font-mono text-meta text-fg-subtle">
        state repos={person.repos.length} variant=C
      </p>
      <p className="mb-3 max-w-xl text-body text-fg-muted">{ACCESS_NOTE}</p>
      <ul className="flex flex-wrap gap-2">
        {person.repos.map((repo) => (
          <li key={`${repo.provider}:${repo.repo}`}>
            <Link
              {...repoLink(repo.provider, repo.repo, variant)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border px-2 py-1 text-chip text-fg hover:border-accent hover:text-accent"
            >
              <span className="font-mono text-fg-subtle">{providerLabel(repo.provider)}</span>
              <span className="truncate">{repo.repo.slice(repo.repo.lastIndexOf("/") + 1)}</span>
              <RoleChip role={roleOf(repo.opened, repo.reviews)} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
