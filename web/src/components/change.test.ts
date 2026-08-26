import { describe as suite, expect, test } from "bun:test";
import type { Change } from "../../../src/changes";
import { describe, interesting } from "./change";

const change = (over: Partial<Change>): Change => ({
  prId: "PR_1",
  kind: "verdict",
  from: null,
  to: null,
  ...over,
});

suite("what a change says", () => {
  test("a transition is words on both sides, never the stored enum", () => {
    // The drawer used to print `changes-requested → approved` because the enum
    // is what the store holds. Nothing on screen should spell a hyphenated
    // identifier at a human.
    expect(
      describe(change({ kind: "verdict", from: "changes-requested", to: "approved" })).sentence,
    ).toBe("changes requested → approved");
    expect(describe(change({ kind: "checks", from: "pending", to: "success" })).sentence).toBe(
      "ci running → green",
    );
    expect(describe(change({ kind: "merge", from: "clean", to: "conflicted" })).sentence).toBe(
      "clean → conflicted",
    );
  });

  test("a bucket move names both buckets", () => {
    // `bucket 6 → 1` was the whole of what the interface said about the most
    // interesting move on the board.
    expect(describe(change({ kind: "bucket", from: "6", to: "1" })).sentence).toBe(
      "I blocked it, unchanged → Awaiting me",
    );
  });

  test("the base branch is the point of a retarget", () => {
    // GitHub marks a retarget in no other way, so "retargeted" alone withholds
    // the only fact that matters.
    expect(describe(change({ kind: "retargeted", from: "main", to: "release" })).sentence).toBe(
      "base main → release",
    );
  });

  test("a kind whose name is the whole story gets no arrow", () => {
    // `joined` carries the repo in `to`, which rendered as
    // "new nebulaltd/bond-backend" — a transition to a repository name.
    expect(describe(change({ kind: "joined", to: "org/repo" })).sentence).toBe("joined the board");
    expect(describe(change({ kind: "ready", from: "draft", to: "ready" })).sentence).toBe(
      "ready for review",
    );
    expect(
      describe(change({ kind: "review-requested", from: "i-requested-changes", to: "awaiting-me" }))
        .sentence,
    ).toBe("review requested");
  });

  test("an object id is abbreviated, and only an object id", () => {
    // `pushed-while-blocked` carries two 40-character head oids.
    const pushed = describe(
      change({ kind: "pushed-while-blocked", from: "a".repeat(40), to: "b".repeat(40) }),
    );
    expect(pushed.sentence).toBe("pushed since my review");
    // A branch name is not an oid and must survive intact.
    expect(describe(change({ kind: "retargeted", from: "abc", to: "release/2026" })).sentence).toBe(
      "base abc → release/2026",
    );
  });

  test("the spoken form has no arrow in it", () => {
    // A screen reader reads `→` as "right arrow" at best and silently at worst.
    const said = describe(change({ kind: "checks", from: "pending", to: "failing" }));
    expect(said.sentence).toContain("→");
    expect(said.spoken).toBe("ci running → failing".replace("→", "to"));
    expect(said.spoken).not.toContain("→");
  });
});

suite("which changes are worth showing", () => {
  test("a bucket move is dropped when something else explains it", () => {
    // Measured on one real sync: three pull requests each carried
    // `review-requested` *and* `bucket 6 → 1`, and the board rendered `asked`
    // beside `moved` — two chips for one fact.
    const changes = [
      change({ kind: "bucket", from: "6", to: "1" }),
      change({ kind: "review-requested", from: "i-requested-changes", to: "awaiting-me" }),
    ];
    expect(interesting(changes).map((c) => c.kind)).toEqual(["review-requested"]);
  });

  test("a bucket move alone is the whole story and is kept", () => {
    // A stale block resolving moves the bucket and nothing else.
    const changes = [change({ kind: "bucket", from: "2", to: "6" })];
    expect(interesting(changes).map((c) => c.kind)).toEqual(["bucket"]);
  });

  test("what is left comes out most significant first", () => {
    const changes = [
      change({ kind: "checks", from: "pending", to: "success" }),
      change({ kind: "review-requested", from: "mine", to: "awaiting-me" }),
      change({ kind: "verdict", from: "approved", to: "changes-requested" }),
    ];
    expect(interesting(changes).map((c) => c.kind)).toEqual([
      "review-requested",
      "verdict",
      "checks",
    ]);
  });

  test("nothing in, nothing out", () => {
    expect(interesting([])).toEqual([]);
  });
});
