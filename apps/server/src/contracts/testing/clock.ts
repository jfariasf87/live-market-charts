import type { EpochMs } from '@md/protocol/base';
import type { Clock, Timer } from '../clock.ts';

interface Scheduled {
  readonly seq: number;
  due: number;
  /** Repeats this often; absent for a one-off. */
  readonly every?: number;
  readonly callback: () => void;
}

/** Lets every promise continuation already queued run before the next step. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * A `Clock` that stands still until a test moves it. `advance` runs every timer that falls due on
 * the way, in time order (ties in the order they were scheduled), letting the code each one wakes
 * run before the next, so a loop that sleeps again inside the window is followed through.
 */
export class ManualClock implements Clock {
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
    return this.#schedule(Math.max(0, delayMs), undefined, callback);
  }

  every(intervalMs: number, callback: () => void): Timer {
    const interval = Math.max(1, intervalMs);
    return this.#schedule(interval, interval, callback);
  }

  sleep(delayMs: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const abort = () => {
        timer.cancel();
        reject(signal?.reason);
      };
      const timer = this.after(delayMs, () => {
        signal?.removeEventListener('abort', abort);
        resolve();
      });
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  /** Timers waiting to run. */
  get pending(): number {
    return this.#timers.size;
  }

  /** Moves the time on by `ms`, running what falls due on the way. */
  async advance(ms: number): Promise<void> {
    const target = this.#now + Math.max(0, ms);
    for (;;) {
      await settle();
      const next = [...this.#timers.values()]
        .filter((timer) => timer.due <= target)
        .reduce<Scheduled | undefined>(
          (soonest, timer) =>
            soonest === undefined ||
            timer.due < soonest.due ||
            (timer.due === soonest.due && timer.seq < soonest.seq)
              ? timer
              : soonest,
          undefined,
        );
      if (next === undefined) break;
      this.#now = next.due;
      if (next.every === undefined) this.#timers.delete(next.seq);
      else next.due += next.every;
      next.callback();
    }
    this.#now = target;
    await settle();
  }

  #schedule(delay: number, every: number | undefined, callback: () => void): Timer {
    this.#seq += 1;
    const seq = this.#seq;
    const timer: Scheduled =
      every === undefined
        ? { seq, due: this.#now + delay, callback }
        : { seq, due: this.#now + delay, every, callback };
    this.#timers.set(seq, timer);
    return { cancel: () => this.#timers.delete(seq) };
  }
}
