// The real server `Clock`: `Date.now()` and Node timers, with delays longer than Node holds
// waited out in steps. Both servers run on it (`@md/server/contracts`); tests use `ManualClock`.
import type { EpochMs } from '@md/protocol/base';
import type { Clock, Timer } from './clock.ts';

/** Maximum delay Node's `setTimeout` accepts without overflowing to 1 ms (2^31 - 1 ms). */
export const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * The real server `Clock`: `Date.now()` plus Node timers, chunking delays longer than
 * `MAX_TIMEOUT_MS` (~24.8 days) into steps so long timers never overflow.
 */
export function createSystemClock(): Clock {
  const after = (delayMs: number, callback: () => void): Timer => {
    const safeDelay = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 0;
    const target = Date.now() + safeDelay;
    let cancelled = false;
    let handle: ReturnType<typeof setTimeout> | undefined;

    const scheduleStep = (remaining: number): void => {
      const step = Math.min(remaining, MAX_TIMEOUT_MS);
      handle = setTimeout(() => {
        if (cancelled) return;
        const left = target - Date.now();
        if (left > 0) {
          scheduleStep(left);
        } else {
          handle = undefined;
          callback();
        }
      }, step);
    };

    scheduleStep(safeDelay);

    return {
      cancel(): void {
        if (cancelled) return;
        cancelled = true;
        if (handle !== undefined) {
          clearTimeout(handle);
          handle = undefined;
        }
      },
    };
  };

  const every = (intervalMs: number, callback: () => void): Timer => {
    const interval = Number.isFinite(intervalMs) ? Math.max(1, intervalMs) : 1;
    let cancelled = false;
    let current: Timer | undefined;

    const tick = (): void => {
      if (cancelled) return;
      callback();
      if (!cancelled) {
        current = after(interval, tick);
      }
    };

    current = after(interval, tick);

    return {
      cancel(): void {
        if (cancelled) return;
        cancelled = true;
        current?.cancel();
        current = undefined;
      },
    };
  };

  const sleep = (delayMs: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolveSleep, rejectSleep) => {
      if (signal?.aborted) {
        rejectSleep(signal.reason);
        return;
      }
      const onAbort = (): void => {
        timer.cancel();
        rejectSleep(signal?.reason);
      };
      const timer = after(delayMs, () => {
        signal?.removeEventListener('abort', onAbort);
        resolveSleep();
      });
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  return {
    now: (): EpochMs => Date.now(),
    after,
    every,
    sleep,
  };
}
