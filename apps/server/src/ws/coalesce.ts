// Latest-wins per-subscription coalescing capped at 4 Hz (at most one frame every 250 ms)
// for browser WebSocket bar and quote fan-out.
import { marketKey } from '@md/core/market/instrument';
import type { Quote } from '@md/protocol/market';
import type { Clock, Timer } from '../contracts/clock.ts';
import type { BarEvent, SeriesResetEvent } from '../contracts/market.ts';

/** Minimum interval between updates of one subscription (250 ms = at most 4 Hz). */
export const COALESCE_INTERVAL_MS = 250;

/**
 * Latest-wins coalescer for a single bar subscription (`subscribe_bars`).
 *
 * - Delivers the first bar immediately on the leading edge, then coalesces updates for the next
 *   `intervalMs` (250 ms = 4 Hz) so the newest state wins.
 * - Preserves a closed (`final: true`) bar if a newer bucket opens inside the same cooldown window,
 *   flushing the close first and the new forming bar on the next tick so the 4 Hz cap is never
 *   exceeded.
 * - `SeriesResetEvent` drops any pending pre-reset bars and is forwarded immediately.
 */
export class BarCoalescer {
  readonly #clock: Clock;
  readonly #intervalMs: number;
  readonly #onFlush: (event: BarEvent | SeriesResetEvent) => void;
  #lastSentAt = -Infinity;
  #pendingClosed: BarEvent | null = null;
  #pendingLatest: BarEvent | null = null;
  #timer: Timer | null = null;
  #cancelled = false;

  constructor(
    clock: Clock,
    onFlush: (event: BarEvent | SeriesResetEvent) => void,
    intervalMs: number = COALESCE_INTERVAL_MS,
  ) {
    this.#clock = clock;
    this.#onFlush = onFlush;
    this.#intervalMs = Math.max(1, intervalMs);
  }

  /** Enqueues or immediately flushes a bar or reset event. */
  push(event: BarEvent | SeriesResetEvent): void {
    if (this.#cancelled) return;

    if (event.type === 'reset') {
      // A reset supersedes any buffered pre-reset bars.
      this.#clearPending();
      this.#lastSentAt = -Infinity;
      this.#onFlush(event);
      return;
    }

    const now = this.#clock.now();
    if (this.#timer === null && now - this.#lastSentAt >= this.#intervalMs) {
      this.#lastSentAt = now;
      this.#onFlush(event);
      return;
    }

    if (this.#pendingLatest === null) {
      this.#pendingLatest = event;
    } else if (event.candle.openTime > this.#pendingLatest.candle.openTime) {
      if (this.#pendingLatest.final) {
        this.#pendingClosed = this.#pendingLatest;
      }
      this.#pendingLatest = event;
    } else if (event.candle.openTime === this.#pendingLatest.candle.openTime) {
      // Latest update for the same bar wins (keeps final=true if already finalized unless replaced).
      this.#pendingLatest = event;
    } else {
      // Out-of-order older bar is ignored so the series stays monotonic.
      return;
    }

    if (this.#timer === null) {
      const delay = Math.max(0, this.#lastSentAt + this.#intervalMs - now);
      this.#timer = this.#clock.after(delay, () => this.#flush());
    }
  }

  /** Cancels any pending flush timer and drops queued events. */
  cancel(): void {
    this.#cancelled = true;
    this.#clearPending();
  }

  #flush(): void {
    this.#timer = null;
    if (this.#cancelled) return;

    if (this.#pendingClosed !== null) {
      const closed = this.#pendingClosed;
      this.#pendingClosed = null;
      this.#lastSentAt = this.#clock.now();
      this.#onFlush(closed);
      if (!this.#cancelled && this.#pendingLatest !== null && this.#timer === null) {
        this.#timer = this.#clock.after(this.#intervalMs, () => this.#flush());
      }
      return;
    }

    if (this.#pendingLatest !== null) {
      const latest = this.#pendingLatest;
      this.#pendingLatest = null;
      this.#lastSentAt = this.#clock.now();
      this.#onFlush(latest);
    }
  }

  #clearPending(): void {
    this.#timer?.cancel();
    this.#timer = null;
    this.#pendingClosed = null;
    this.#pendingLatest = null;
  }
}

/**
 * Latest-wins coalescer for a single quote subscription (`subscribe_quotes`).
 *
 * - Delivers immediately on the leading edge, then coalesces updates per market (latest wins) and
 *   flushes all changed markets together as one batch after `intervalMs` (250 ms = 4 Hz).
 */
export class QuoteCoalescer {
  readonly #clock: Clock;
  readonly #intervalMs: number;
  readonly #onFlush: (quotes: Quote[]) => void;
  #lastSentAt = -Infinity;
  readonly #pending = new Map<string, Quote>();
  #timer: Timer | null = null;
  #cancelled = false;

  constructor(
    clock: Clock,
    onFlush: (quotes: Quote[]) => void,
    intervalMs: number = COALESCE_INTERVAL_MS,
  ) {
    this.#clock = clock;
    this.#onFlush = onFlush;
    this.#intervalMs = Math.max(1, intervalMs);
  }

  /** Enqueues or immediately flushes a quote change. */
  push(quote: Quote): void {
    if (this.#cancelled) return;

    const now = this.#clock.now();
    if (this.#timer === null && now - this.#lastSentAt >= this.#intervalMs) {
      this.#lastSentAt = now;
      this.#onFlush([quote]);
      return;
    }

    this.#pending.set(marketKey(quote.market), quote);
    if (this.#timer === null) {
      const delay = Math.max(0, this.#lastSentAt + this.#intervalMs - now);
      this.#timer = this.#clock.after(delay, () => this.#flush());
    }
  }

  /** Cancels any pending flush timer and drops queued quotes. */
  cancel(): void {
    this.#cancelled = true;
    this.#timer?.cancel();
    this.#timer = null;
    this.#pending.clear();
  }

  #flush(): void {
    this.#timer = null;
    if (this.#cancelled || this.#pending.size === 0) return;

    const batch = [...this.#pending.values()];
    this.#pending.clear();
    this.#lastSentAt = this.#clock.now();
    this.#onFlush(batch);
  }
}
