// Time and timer injection for @md/providers: structurally compatible with the server's `Clock`
// contract (`apps/server/src/contracts/clock.ts`), so production passes the real clock and tests
// run on a manual one without ever sleeping for real.
import type { EpochMs } from '@md/protocol/base';

/** A scheduled callback; cancelling one that already ran, or twice, does nothing. */
export interface Timer {
  cancel(): void;
}

/**
 * The time and timers shared by HTTP timeouts, retry sleeps, rate limiters, paging pauses and
 * catalog TTLs. Delays below 0 count as 0.
 */
export interface ProviderClock {
  /** Milliseconds since the Unix epoch, UTC. */
  now(): EpochMs;
  /** Calls `callback` once, `delayMs` from now. */
  after(delayMs: number, callback: () => void): Timer;
  /**
   * Resolves `delayMs` from now. Aborting `signal` cancels the wait and rejects with its reason, at
   * once when it is already aborted.
   */
  sleep(delayMs: number, signal?: AbortSignal): Promise<void>;
}

/** Node's `setTimeout` caps at 2^31 - 1 ms (~24.8 days); longer waits step through this ceiling. */
const MAX_TIMEOUT_MS = 0x7fff_ffff;

function sleepWithClock(
  clock: Pick<ProviderClock, 'after'>,
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      timer.cancel();
      reject(signal?.reason);
    };
    const timer = clock.after(delayMs, () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function scheduleSystemAfter(delayMs: number, callback: () => void): Timer {
  let cancelled = false;
  let handle: ReturnType<typeof setTimeout> | undefined;
  let remaining = Math.max(0, delayMs);

  const step = () => {
    if (cancelled) return;
    const chunk = Math.min(remaining, MAX_TIMEOUT_MS);
    remaining -= chunk;
    handle = setTimeout(() => {
      handle = undefined;
      if (cancelled) return;
      if (remaining > 0) {
        step();
      } else {
        callback();
      }
    }, chunk);
  };

  step();
  return {
    cancel() {
      cancelled = true;
      if (handle !== undefined) {
        clearTimeout(handle);
        handle = undefined;
      }
    },
  };
}

/** The wall-clock implementation backed by `Date.now` and Node timers. */
export const systemClock: ProviderClock = {
  now(): EpochMs {
    return Date.now();
  },
  after(delayMs: number, callback: () => void): Timer {
    return scheduleSystemAfter(delayMs, callback);
  },
  sleep(delayMs: number, signal?: AbortSignal): Promise<void> {
    return sleepWithClock(this, delayMs, signal);
  },
};

interface Scheduled {
  readonly seq: number;
  readonly due: number;
  readonly callback: () => void;
}

/** Lets every promise continuation already queued run before the next step. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * A `ProviderClock` that stands still until moved with `advance`. Timers fire in due-time order
 * (ties by scheduling order), letting microtasks triggered by each timer settle before the next.
 */
export class ManualClock implements ProviderClock {
  #now: EpochMs;
  #seq = 0;
  readonly #timers = new Map<number, Scheduled>();

  constructor(start: EpochMs = 0) {
    this.#now = start;
  }

  now(): EpochMs {
    return this.#now;
  }

  after(delayMs: number, callback: () => void): Timer {
    this.#seq += 1;
    const seq = this.#seq;
    this.#timers.set(seq, { seq, due: this.#now + Math.max(0, delayMs), callback });
    return { cancel: () => this.#timers.delete(seq) };
  }

  sleep(delayMs: number, signal?: AbortSignal): Promise<void> {
    return sleepWithClock(this, delayMs, signal);
  }

  /** Number of timers currently waiting to fire. */
  get pending(): number {
    return this.#timers.size;
  }

  /** Advances time by `ms`, firing every timer due within the window in order. */
  async advance(ms: number): Promise<void> {
    const target = this.#now + Math.max(0, ms);
    for (;;) {
      await settle();
      let soonest: Scheduled | undefined;
      for (const timer of this.#timers.values()) {
        if (timer.due > target) continue;
        if (
          soonest === undefined ||
          timer.due < soonest.due ||
          (timer.due === soonest.due && timer.seq < soonest.seq)
        ) {
          soonest = timer;
        }
      }
      if (soonest === undefined) break;
      this.#now = soonest.due;
      this.#timers.delete(soonest.seq);
      soonest.callback();
    }
    this.#now = target;
    await settle();
  }
}
