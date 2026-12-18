// Ported from DegenView src/service/net/rate_limit.rs (GPL-3.0-only), extended with priority lanes
// (interactive > alerts > background), FIFO fairness within a lane, token buckets and AbortSignal.
import { LANES, type Lane, type RateLimit } from '../provider/index.ts';
import { type ProviderClock, systemClock, type Timer } from './clock.ts';

/**
 * Shared rate limiter in front of a provider. Waiters are served in lane priority order
 * (`interactive`, then `alerts`, then `background`), FIFO within each lane. Aborting a waiter's
 * signal removes it without consuming a slot or token.
 */
export interface RateLimiter {
  acquire(lane: Lane, signal?: AbortSignal): Promise<void>;
  /** Number of callers currently queued waiting for a slot or token. */
  readonly pending: number;
}

interface Waiter {
  readonly lane: Lane;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
  readonly cleanup: () => void;
}

class LaneQueues {
  readonly #queues: Record<Lane, Waiter[]> = {
    interactive: [],
    alerts: [],
    background: [],
  };
  #size = 0;

  get size(): number {
    return this.#size;
  }

  push(waiter: Waiter): void {
    this.#queues[waiter.lane].push(waiter);
    this.#size += 1;
  }

  shift(): Waiter | undefined {
    for (const lane of LANES) {
      const queue = this.#queues[lane];
      const waiter = queue.shift();
      if (waiter !== undefined) {
        this.#size -= 1;
        return waiter;
      }
    }
    return undefined;
  }

  remove(waiter: Waiter): boolean {
    const queue = this.#queues[waiter.lane];
    const index = queue.indexOf(waiter);
    if (index === -1) return false;
    queue.splice(index, 1);
    this.#size -= 1;
    return true;
  }
}

/**
 * Enforces a minimum gap (`gapMs`) between consecutive acquisitions. Unlike a naive pre-booking
 * queue, slots are handed out when they become ready, so an `interactive` caller that arrives while
 * a slot is cooling down always goes ahead of queued `alerts` and `background` callers.
 */
class SpacingLimiter implements RateLimiter {
  readonly #gapMs: number;
  readonly #clock: ProviderClock;
  readonly #queues = new LaneQueues();
  #nextSlotMs: number | undefined;
  #timer: Timer | undefined;

  constructor(gapMs: number, clock: ProviderClock) {
    if (!Number.isFinite(gapMs) || gapMs < 0) {
      throw new RangeError(`gapMs must be a finite non-negative number, got ${gapMs}`);
    }
    this.#gapMs = gapMs;
    this.#clock = clock;
  }

  get pending(): number {
    return this.#queues.size;
  }

  acquire(lane: Lane, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason);
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (this.#queues.remove(waiter)) {
          if (this.#queues.size === 0) {
            this.#cancelTimer();
          }
          reject(signal?.reason);
        }
      };
      const waiter: Waiter = {
        lane,
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#queues.push(waiter);
      this.#drain();
    });
  }

  #drain(): void {
    while (this.#queues.size > 0) {
      const now = this.#clock.now();
      if (this.#nextSlotMs !== undefined && now < this.#nextSlotMs) {
        this.#schedule(this.#nextSlotMs - now);
        return;
      }
      const waiter = this.#queues.shift();
      if (waiter === undefined) break;
      waiter.cleanup();
      this.#nextSlotMs = this.#gapMs === 0 ? now : now + this.#gapMs;
      waiter.resolve();
    }
    if (this.#queues.size === 0) {
      this.#cancelTimer();
    }
  }

  #schedule(delayMs: number): void {
    if (this.#timer !== undefined) return;
    this.#timer = this.#clock.after(delayMs, () => {
      this.#timer = undefined;
      this.#drain();
    });
  }

  #cancelTimer(): void {
    if (this.#timer !== undefined) {
      this.#timer.cancel();
      this.#timer = undefined;
    }
  }
}

/**
 * Allows bursts of up to `capacity` requests, then refills one token every `refillMs` up to
 * `capacity`. Queued callers wake in lane priority order as tokens refill.
 */
class TokenBucketLimiter implements RateLimiter {
  readonly #capacity: number;
  readonly #refillMs: number;
  readonly #clock: ProviderClock;
  readonly #queues = new LaneQueues();
  #tokens: number;
  #lastRefillMs: number;
  #timer: Timer | undefined;

  constructor(capacity: number, refillMs: number, clock: ProviderClock) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError(`capacity must be a positive integer, got ${capacity}`);
    }
    if (!Number.isFinite(refillMs) || refillMs < 0) {
      throw new RangeError(`refillMs must be a finite non-negative number, got ${refillMs}`);
    }
    this.#capacity = capacity;
    this.#refillMs = refillMs;
    this.#clock = clock;
    this.#tokens = capacity;
    this.#lastRefillMs = clock.now();
  }

  get pending(): number {
    return this.#queues.size;
  }

  acquire(lane: Lane, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason);
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (this.#queues.remove(waiter)) {
          if (this.#queues.size === 0) {
            this.#cancelTimer();
          }
          reject(signal?.reason);
        }
      };
      const waiter: Waiter = {
        lane,
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#queues.push(waiter);
      this.#drain();
    });
  }

  #refill(now: number): void {
    if (this.#tokens >= this.#capacity) {
      this.#lastRefillMs = now;
      return;
    }
    if (this.#refillMs === 0) {
      this.#tokens = this.#capacity;
      this.#lastRefillMs = now;
      return;
    }
    const elapsed = now - this.#lastRefillMs;
    if (elapsed >= this.#refillMs) {
      const added = Math.floor(elapsed / this.#refillMs);
      this.#tokens = Math.min(this.#capacity, this.#tokens + added);
      if (this.#tokens >= this.#capacity) {
        this.#lastRefillMs = now;
      } else {
        this.#lastRefillMs += added * this.#refillMs;
      }
    }
  }

  #drain(): void {
    while (this.#queues.size > 0) {
      const now = this.#clock.now();
      this.#refill(now);
      if (this.#tokens < 1) {
        const waitMs = Math.max(0, this.#lastRefillMs + this.#refillMs - now);
        this.#schedule(waitMs);
        return;
      }
      const waiter = this.#queues.shift();
      if (waiter === undefined) break;
      waiter.cleanup();
      if (this.#tokens === this.#capacity) {
        this.#lastRefillMs = now;
      }
      this.#tokens -= 1;
      waiter.resolve();
    }
    if (this.#queues.size === 0) {
      this.#cancelTimer();
    }
  }

  #schedule(delayMs: number): void {
    if (this.#timer !== undefined) return;
    this.#timer = this.#clock.after(delayMs, () => {
      this.#timer = undefined;
      this.#drain();
    });
  }

  #cancelTimer(): void {
    if (this.#timer !== undefined) {
      this.#timer.cancel();
      this.#timer = undefined;
    }
  }
}

/** Creates a min-gap limiter enforcing at least `gapMs` between acquisitions. */
export function createSpacingLimiter(
  gapMs: number,
  clock: ProviderClock = systemClock,
): RateLimiter {
  return new SpacingLimiter(gapMs, clock);
}

/** Creates a token-bucket limiter allowing bursts of `capacity` and refilling one per `refillMs`. */
export function createTokenBucketLimiter(
  capacity: number,
  refillMs: number,
  clock: ProviderClock = systemClock,
): RateLimiter {
  return new TokenBucketLimiter(capacity, refillMs, clock);
}

/** Creates a limiter matching a provider's `RateLimit` configuration. */
export function createRateLimiter(
  config: RateLimit,
  clock: ProviderClock = systemClock,
): RateLimiter {
  if (config.kind === 'spacing') {
    return createSpacingLimiter(config.gapMs, clock);
  }
  return createTokenBucketLimiter(config.capacity, config.refillMs, clock);
}
