/**
 * What changed, in words.
 *
 * The board stored the answer all along and no surface said it. A `Change`
 * carries `from` and `to`, and every one of the three places that rendered one
 * threw them away or printed them raw: the pulse panel showed a one-word chip
 * (`moved`), the board row showed the same, and the detail drawer showed the
 * stored enum (`bucket 6 → 1`, `i-requested-changes → awaiting-me`). So the
 * question "what changed on this pull request" was unanswerable on the screen
 * that exists to answer it.
 *
 * One vocabulary, three densities:
 *
 * - `ChangeSentence` — the pulse panel and the drawer: the transition in the
 *   same words the state badges use.
 * - `ChangeMarks` — the board row: the short marker, because that row's job is
 *   current state and the change is only a flag that it moved.
 * - `interesting` — shared: drops the change that explains nothing.
 */

import { KIND_ORDER, label, type Change, type ChangeKind } from "../../../src/changes";
import { BUCKETS, type PullRequest } from "../../../src/domain";
import { Badge, type Tone } from "./ui";

/**
 * Standing, in the first person. Same wording as the detail drawer's own field,
 * because a change and the state it produced must not be described differently
 * on two halves of one screen.
 */
const STANDING: Record<PullRequest["standing"], string> = {
  mine: "mine",
  "awaiting-me": "waiting on me",
  "i-requested-changes": "blocked by me",
  "i-approved": "approved by me",
  "i-commented": "commented on",
  "not-involved": "not mine",
};

const VERDICT: Record<string, string> = {
  approved: "approved",
  "changes-requested": "changes requested",
  "awaiting-review": "awaiting review",
  "review-optional": "review optional",
};

const CHECKS: Record<string, string> = {
  success: "green",
  failing: "failing",
  pending: "running",
  none: "none",
};

const MERGE: Record<string, string> = {
  clean: "clean",
  conflicted: "conflicted",
  unknown: "unknown",
};

const BUCKET_LABEL: Record<string, string> = Object.fromEntries(
  BUCKETS.map((bucket) => [String(bucket.id), bucket.label]),
);

/**
 * A git object id, abbreviated — and only an object id.
 *
 * A `pushed-while-blocked` change carries two 40-character head oids. Anything
 * that is not plainly an oid is left alone: a branch name, a verdict, a bucket
 * number.
 */
function short(value: string): string {
  return /^[0-9a-f]{20,}$/.test(value) ? value.slice(0, 7) : value;
}

/** How each kind reads. `null` sides are omitted rather than printed as "null". */
const WORDS: Record<ChangeKind, Record<string, string> | null> = {
  joined: null,
  left: null,
  "pushed-while-blocked": null,
  retargeted: null,
  "review-requested": STANDING,
  verdict: VERDICT,
  checks: CHECKS,
  merge: MERGE,
  ready: null,
  bucket: BUCKET_LABEL,
};

/**
 * Kinds whose name is the whole story, so a transition would add noise.
 *
 * `new` needs no "from" — there was nothing before it. `pushed since my review`
 * carries two head oids that say nothing a human reads. `ready` is
 * `draft → ready`, which is what the word already means.
 */
const SELF_EVIDENT: Partial<Record<ChangeKind, string>> = {
  joined: "joined the board",
  left: "left the board",
  "pushed-while-blocked": "pushed since my review",
  ready: "ready for review",
  "review-requested": "review requested",
};

/** The tone each kind carries. Never the only signal — every chip has words. */
const TONE: Record<ChangeKind, Tone> = {
  "review-requested": "urgent",
  "pushed-while-blocked": "urgent",
  retargeted: "warn",
  joined: "info",
  left: "mute",
  verdict: "warn",
  ready: "info",
  merge: "warn",
  checks: "warn",
  bucket: "mute",
};

export interface Described {
  kind: ChangeKind;
  /** The short marker: `asked`, `new`, `ci`. */
  mark: string;
  /** The full sentence: `ci running → green`, `blocked by me → waiting on me`. */
  sentence: string;
  /** The same sentence with the arrow spelled out, for a screen reader. */
  spoken: string;
  tone: Tone;
}

/**
 * One change, in words.
 *
 * `retargeted` is the reason `from` is worth keeping even when it is a bare
 * string: "base moved" tells you nothing, and `base main → release` tells you
 * the whole thing.
 */
export function describe(change: Change): Described {
  const words = WORDS[change.kind];
  const say = (value: string): string => words?.[value] ?? short(value);
  const evident = SELF_EVIDENT[change.kind];
  const tone = TONE[change.kind];
  const mark = label(change.kind);

  if (evident !== undefined) {
    return { kind: change.kind, mark, sentence: evident, spoken: evident, tone };
  }

  const prefix = change.kind === "checks" ? "ci " : change.kind === "retargeted" ? "base " : "";
  if (change.from !== null && change.to !== null) {
    const from = say(change.from);
    const to = say(change.to);
    return {
      kind: change.kind,
      mark,
      sentence: `${prefix}${from} → ${to}`,
      spoken: `${prefix}${from} to ${to}`,
      tone,
    };
  }
  const only = say(change.to ?? change.from ?? "");
  return { kind: change.kind, mark, sentence: `${prefix}${only}`, spoken: `${prefix}${only}`, tone };
}

/**
 * The changes worth showing, most significant first.
 *
 * Drops the bucket move whenever anything else explains it, which is nearly
 * always: a bucket is *computed* from verdict, checks, merge state and standing,
 * so a row that shows `review requested` and then also `blocked by me → waiting
 * on me` has said the same thing twice. Live data from one sync: three pull
 * requests each carried `review-requested` **and** `bucket 6 → 1`, and rendered
 * as `asked` `moved` — two chips, one fact, neither of them legible.
 *
 * When a bucket move is the *only* change it is the whole story — a stale block
 * resolving, say — and then it is shown with both bucket names.
 */
export function interesting(changes: Change[]): Change[] {
  const ranked = [...changes].sort(
    (a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
  );
  const explained = ranked.filter((change) => change.kind !== "bucket");
  return explained.length > 0 ? explained : ranked;
}

/** The full transitions, as chips. The pulse panel and the detail drawer. */
export function ChangeSentences({ changes }: { changes: Change[] }) {
  const shown = interesting(changes);
  if (shown.length === 0) return null;

  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {shown.map((change) => {
        const said = describe(change);
        return (
          <Badge key={change.kind} tone={said.tone} aria-label={said.spoken}>
            {said.sentence}
          </Badge>
        );
      })}
    </span>
  );
}

/**
 * The short markers, for a row whose subject is current state.
 *
 * The full sentence is on the chip's tooltip and its accessible name, so the
 * dense row stays dense without becoming a riddle.
 */
export function ChangeMarks({ changes }: { changes: Change[] }) {
  const shown = interesting(changes);
  if (shown.length === 0) return null;

  return (
    <>
      {shown.map((change) => {
        const said = describe(change);
        return (
          <Badge
            key={change.kind}
            tone={said.tone}
            title={said.sentence}
            aria-label={said.spoken}
          >
            {said.mark}
          </Badge>
        );
      })}
    </>
  );
}
