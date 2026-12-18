// Ported from DegenView src/service/stream/mod.rs (`Lease`, `Worker`, `Stream`) (GPL-3.0-only).
// Time-bounded lease, rate-limited wake (at most once per 250 ms), and multi-worker stream
// supervision over an injected Clock.
import type { Clock, Timer } from '../../contracts/clock.ts';

/** How often a burst of messages wakes a subscriber at most (`stream::REPAINT_EVERY_MS`). */
export const WAKE_EVERY_MS = 250;
/** How often the lease watchdog checks for expiration (`stream::WATCH_EVERY`). */
export const WATCH_EVERY_MS = 250;

/** A lease that stays active until `expiresAtMs` on `clock` (`stream::Lease`). */
export class TimedLease {
  readonly #clock: Clock;
  #expiresAtMs = 0;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Marks the feed wanted for `spanMs` from now. Zero or negative expires immediately. */
  renew(spanMs: number): void {
    this.#expiresAtMs = this.#clock.now() + spanMs;
  }

  /** Whether the lease has not yet expired. */
  isHeld(): boolean {
    return this.#clock.now() < this.#expiresAtMs;
  }
}

/** Shared coordination state for a leased stream's workers (`stream::Worker`). */
export class StreamWorker {
  readonly #lease: TimedLease;
  readonly #clock: Clock;
  readonly #onWake: () => void;
  #lastWakeMs = -Infinity;
  readonly #controller = new AbortController();
  #started = 0;
  #running = 0;

  constructor(lease: TimedLease, clock: Clock, onWake: () => void) {
    this.#lease = lease;
    this.#clock = clock;
    this.#onWake = onWake;
  }

  /** Abort signal tripped when the stream is stopped or its lease lapses. */
  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  /** Whether shutdown has been requested. */
  get stopped(): boolean {
    return this.#controller.signal.aborted;
  }

  /** Whether the underlying lease is still held. */
  isWanted(): boolean {
    return this.#lease.isHeld();
  }

  /** Number of tasks currently running on this stream. */
  get runningCount(): number {
    return this.#running;
  }

  /** Number of tasks started on this stream. */
  get startedCount(): number {
    return this.#started;
  }

  /** Wakes the listener at most once every `WAKE_EVERY_MS` (250 ms). */
  wake(): void {
    const now = this.#clock.now();
    if (now - this.#lastWakeMs >= WAKE_EVERY_MS) {
      this.#lastWakeMs = now;
      this.#onWake();
    }
  }

  /** Signals shutdown to every worker task. */
  stop(): void {
    if (!this.#controller.signal.aborted) {
      this.#controller.abort();
    }
  }

  /** Tracks one async worker task lifecycle. */
  spawn(work: (worker: StreamWorker) => Promise<void> | void): void {
    this.#started += 1;
    this.#running += 1;
    Promise.resolve()
      .then(() => work(this))
      .catch(() => {
        // Worker failures end that task so `LeasedStream.isRunning()` reports unhealthy.
      })
      .finally(() => {
        this.#running -= 1;
      });
  }
}

/**
 * Supervises one or more worker tasks under a `TimedLease` (`stream::Stream`).
 * A watchdog cancels every worker once the lease lapses; `stop()` closes them immediately.
 */
export class LeasedStream {
  readonly worker: StreamWorker;
  readonly #watchdog: Timer;

  constructor(lease: TimedLease, clock: Clock, onWake: () => void) {
    this.worker = new StreamWorker(lease, clock, onWake);
    this.#watchdog = clock.every(WATCH_EVERY_MS, () => {
      if (this.worker.stopped) {
        this.#watchdog.cancel();
        return;
      }
      if (!lease.isHeld()) {
        this.stop();
      }
    });
  }

  /** Starts a supervised task on this stream. */
  spawn(work: (worker: StreamWorker) => Promise<void> | void): void {
    this.worker.spawn(work);
  }

  /**
   * Whether every started worker is still running. A partial failure marks the stream not running
   * so the caller replaces it whole rather than running degraded.
   */
  isRunning(): boolean {
    return (
      !this.worker.stopped &&
      this.worker.startedCount > 0 &&
      this.worker.runningCount === this.worker.startedCount
    );
  }

  /** Stops the watchdog and aborts every worker immediately. */
  stop(): void {
    this.#watchdog.cancel();
    this.worker.stop();
  }
}
