// Time, passed in: every server module reads the time and waits through a `Clock`, so tests run on
// a manual one (`testing/clock.ts`) and never sleep.
import type { EpochMs } from '@md/protocol/base';

/**
 * A scheduled callback; cancelling one that already ran, or twice, does nothing. It stands for
 * DegenView's `shutdown` flag, which its waits check so a dropped feed stops at once.
 */
export interface Timer {
  cancel(): void;
}

/**
 * The time and the timers. DegenView reads the time where it needs it (`SystemTime::now`,
 * `Instant::now`) and blocks threads to wait (`ws::Backoff::wait`, `RateLimiter::wait_for_slot`,
 * `Paging::pause`); here those waits are timers and promises on an injected clock.
 *
 * Delays below 0 count as 0, and a callback never runs synchronously inside the call that
 * scheduled it. Delays may be longer than Node's timers hold (2³¹ − 1 ms, about 24.8 days): the
 * clock waits them out in steps.
 */
export interface Clock {
  /** Milliseconds since the Unix epoch, UTC. */
  now(): EpochMs;
  /** Calls `callback` once, `delayMs` from now. */
  after(delayMs: number, callback: () => void): Timer;
  /** Calls `callback` every `intervalMs` (at least 1) until cancelled. */
  every(intervalMs: number, callback: () => void): Timer;
  /**
   * Resolves `delayMs` from now. Aborting `signal` cancels the wait and rejects with its reason, at
   * once when it is already aborted.
   */
  sleep(delayMs: number, signal?: AbortSignal): Promise<void>;
}
