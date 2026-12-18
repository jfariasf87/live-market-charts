// Offset-based test clock wrapping the server's real `Clock`. Shifting the clock moves `now()`
// for the fixture provider, alert runners and stores while keeping real Node timers active.
import type { EpochMs } from '@md/protocol/base';
import type { Clock, Timer } from '../contracts/clock.ts';

/** A `Clock` whose wall time can be shifted for deterministic end-to-end tests. */
export interface TestClock extends Clock {
  /** Moves the clock forward (or backward) by `deltaMs` and returns the new timestamp. */
  advance(deltaMs: number): EpochMs;
  /** Sets the clock's `now()` to `targetMs` and returns the new timestamp. */
  setNow(targetMs: EpochMs): EpochMs;
  /** Current offset in milliseconds relative to the underlying clock. */
  offset(): number;
}

/** Wraps `base` with a mutable offset; timers continue to run on `base`. */
export function createTestClock(base: Clock): TestClock {
  let offsetMs = 0;

  return {
    now(): EpochMs {
      return base.now() + offsetMs;
    },
    after(delayMs: number, callback: () => void): Timer {
      return base.after(delayMs, callback);
    },
    every(intervalMs: number, callback: () => void): Timer {
      return base.every(intervalMs, callback);
    },
    sleep(delayMs: number, signal?: AbortSignal): Promise<void> {
      return base.sleep(delayMs, signal);
    },
    advance(deltaMs: number): EpochMs {
      if (!Number.isFinite(deltaMs)) {
        throw new RangeError('Clock delta must be a finite number.');
      }
      offsetMs += Math.trunc(deltaMs);
      return base.now() + offsetMs;
    },
    setNow(targetMs: EpochMs): EpochMs {
      if (!Number.isFinite(targetMs)) {
        throw new RangeError('Target timestamp must be a finite number.');
      }
      offsetMs = Math.trunc(targetMs) - base.now();
      return base.now() + offsetMs;
    },
    offset(): number {
      return offsetMs;
    },
  };
}
