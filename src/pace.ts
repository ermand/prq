/**
 * Keeping prq's share of a forge's time below half.
 *
 * This is the choke point the whole fetch map is about, and it is **not** the
 * queue: it sits inside the two HTTP paths, so every request prq makes — a
 * queued census, an interactive sync, anything a future feature adds — passes
 * through it whether or not it went through a queue (wayfinder ticket 0029).
 *
 * The rule it enforces comes straight off a measurement. GitHub's binding limit
 * is the secondary CPU-time rule — *"no more than 90 seconds of CPU time per 60
 * seconds of real time … no more than 60 seconds of … time for GraphQL"* — and
 * GitHub states plainly that **there is no way to check it**. Ticket 0023
 * measured `performCensus` running ~140s of response time over 141s of real
 * time: about 99% of the allowance, continuously, which is why the primary
 * budget read 5000/5000 while the driver was being throttled.
 *
 * So pacing has to be conservative *by construction*, with no feedback signal.
 * The construction here: over any rolling minute, prq will not spend more than
 * `DUTY_BUDGET_MS` of a provider's response time, and it computes the spend from
 * the request log ticket 0027 already keeps. No new state, no counter to drift,
 * and the log stops being merely diagnostic.
 *
 * Two properties worth stating because they were designed for rather than
 * discovered:
 *
 * - **A short burst is free.** The window has to fill before anything waits, so
 *   an interactive sync — four requests of about a second — never sleeps. It is
 *   the thirty-fourth page of a cold census that does.
 * - **The wait is computed, not polled.** The pacer works out the instant the
 *   window will have rolled far enough and sleeps once, rather than waking every
 *   second to look.
 */

import type { Provider } from "./domain";
import { sleep } from "./throttle";
import { currentTraffic } from "./traffic";

/** The rolling window the budget applies over. GitHub's rule is per 60 seconds. */
export const WINDOW_MS = 60_000;

/**
 * How much of a provider's response time prq will use per window.
 *
 * Half of GitHub's documented 60s-of-GraphQL-per-60s allowance. Half rather than
 * all of it because the allowance is shared with every other tool holding the
 * same token — `gh`, and any coding agent on the machine — and because the rule
 * cannot be observed, so the only safe margin is one taken up front.
 */
export const DUTY_BUDGET_MS = 30_000;

/**
 * The longest a single pacing wait may be.
 *
 * A full window, because that is the longest wait the arithmetic can ever
 * produce: everything in the window is gone after `WINDOW_MS`. The cap exists so
 * a corrupt or clock-skewed log cannot park a request indefinitely.
 */
const MAX_WAIT_MS = WINDOW_MS;

/** One recorded request, as the pacer needs it. */
export interface Spend {
  /** Epoch ms. */
  at: number;
  ms: number;
}

/**
 * How long to wait before spending more of `provider`'s time, given what has
 * already been spent inside the window.
 *
 * Exported for its own sake: this is the arithmetic, and it is worth being able
 * to test without a store or a clock. `recent` may be in any order.
 */
export function waitFor(recent: Spend[], now: number): number {
  const windowStart = now - WINDOW_MS;
  const inside = recent.filter((row) => row.at > windowStart).sort((a, b) => a.at - b.at);
  const spent = inside.reduce((total, row) => total + row.ms, 0);
  if (spent <= DUTY_BUDGET_MS) return 0;

  // Wait exactly long enough for the oldest requests to age out of the window —
  // no more, and never in a poll. `over` is the amount of spend that has to
  // expire; rows expire oldest first, so walk them until enough has gone.
  let over = spent - DUTY_BUDGET_MS;
  for (const row of inside) {
    over -= row.ms;
    if (over <= 0) {
      const expiresAt = row.at + WINDOW_MS;
      return Math.min(Math.max(0, expiresAt - now), MAX_WAIT_MS);
    }
  }
  // Unreachable: the loop subtracts the whole of `spent`, which exceeds `over`.
  return 0;
}

/**
 * Waits, if prq has been spending too much of this provider's time.
 *
 * Reads through the installed traffic sink, so a caller that has not installed
 * one — a test, a headless one-shot scan — is not paced at all. That is
 * deliberate: pacing is a property of the store's history, and with no store
 * there is no history to pace against.
 */
export async function pace(provider: Provider, signal?: AbortSignal): Promise<number> {
  const recent = currentTraffic()?.recentSpend?.(provider, WINDOW_MS);
  if (recent === undefined || recent.length === 0) return 0;
  const wait = waitFor(recent, Date.now());
  if (wait > 0) await sleep(wait, signal);
  return wait;
}
