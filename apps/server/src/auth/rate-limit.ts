// The sign-in limiter, on the injected clock: at most 5 failures per 15 minutes from one network
// and 50 from everywhere. An attempt counts as a failure from the moment it starts until it
// succeeds (S1), so attempts sent together cannot all pass before the first has been answered.
import type { EpochMs } from '@md/protocol/base';
import type { Clock } from '../contracts/clock.ts';

export const LOGIN_MAX_FAILURES = 5;
/** Failures from every network together: many addresses guessing share this many. */
export const LOGIN_MAX_FAILURES_OVERALL = 50;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

export type RateLimitCheck =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterMs: number };

export class LoginRateLimiter {
  readonly #clock: Clock;
  /** When each key's failures were, oldest first. The overall limit bounds how many there are. */
  readonly #failures = new Map<string, EpochMs[]>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /**
   * Starts an attempt by `key`, counted as a failure until `succeeded`, or says how long to wait.
   * A `trusted` key (a network the owner is signed in from) is held to its own limit only, so
   * strangers' failures elsewhere never lock the owner out.
   */
  attempt(key: string, trusted = false): RateLimitCheck {
    const now = this.#clock.now();
    this.#forgetExpired(now);
    const own = this.#failures.get(key) ?? [];
    const ownWait = waitFor(own, LOGIN_MAX_FAILURES, now);
    const overallWait = trusted
      ? 0
      : waitFor([...this.#failures.values()].flat(), LOGIN_MAX_FAILURES_OVERALL, now);
    const retryAfterMs = Math.max(ownWait, overallWait);
    if (retryAfterMs > 0) return { allowed: false, retryAfterMs };
    this.#failures.set(key, [...own, now]);
    return { allowed: true };
  }

  /** The attempt by `key` was right: its failures are forgotten. */
  succeeded(key: string): void {
    this.#failures.delete(key);
  }

  #forgetExpired(now: EpochMs): void {
    for (const [key, times] of this.#failures) {
      const kept = times.filter((at) => at > now - LOGIN_WINDOW_MS);
      if (kept.length === 0) this.#failures.delete(key);
      else this.#failures.set(key, kept);
    }
  }
}

/** How long until fewer than `limit` of `times` are inside the window: 0 when that is now. */
function waitFor(times: readonly EpochMs[], limit: number, now: EpochMs): number {
  const last = times.toSorted((a, b) => b - a)[limit - 1];
  return last === undefined ? 0 : last + LOGIN_WINDOW_MS - now;
}
