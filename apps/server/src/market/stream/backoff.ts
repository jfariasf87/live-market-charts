// Ported from DegenView src/service/net/ws.rs (`Backoff`, `jittered`) and
// src/service/stream/retry.rs (`retry_until_shutdown`, `sleep_unless_stopped`) (GPL-3.0-only).
// Exponential reconnect backoff with bounded jitter and cancellable retry waits over an injected
// Clock.
import type { Clock } from '../../contracts/clock.ts';

/** Initial reconnect delay before jitter (DegenView `Backoff::new`: 1 s). */
export const BACKOFF_INITIAL_MS = 1_000;
/** Maximum reconnect delay before jitter (DegenView `Backoff::wait`: 30 s). */
export const BACKOFF_MAX_MS = 30_000;

/**
 * Applies bounded jitter of 75%..125% to `delayMs` using `randomInt` (`ws::jittered`).
 * `randomInt` mod 51 yields an integer in `0..50`, mapped to `[0.75, 1.25]`.
 */
export function jitteredDelay(delayMs: number, randomInt: number): number {
  const bucket = Math.abs(Math.trunc(randomInt)) % 51;
  return Math.round((delayMs * (75 + bucket)) / 100);
}

/** Source of non-negative integers for jitter; defaults to `Math.random()`. */
export type RandomIntSource = () => number;

function defaultRandomInt(): number {
  return Math.floor(Math.random() * 51);
}

/**
 * Exponential backoff starting at 1 s, doubling up to 30 s, with ±25% jitter (`ws::Backoff`).
 * Reset whenever a session receives a real data frame.
 */
export class Backoff {
  #nextMs: number;
  readonly #initialMs: number;
  readonly #maxMs: number;
  readonly #randomInt: RandomIntSource;

  constructor(options?: {
    readonly initialMs?: number;
    readonly maxMs?: number;
    readonly randomInt?: RandomIntSource;
  }) {
    this.#initialMs = Math.max(1, options?.initialMs ?? BACKOFF_INITIAL_MS);
    this.#maxMs = Math.max(this.#initialMs, options?.maxMs ?? BACKOFF_MAX_MS);
    this.#nextMs = this.#initialMs;
    this.#randomInt = options?.randomInt ?? defaultRandomInt;
  }

  /** Current unjittered next delay in milliseconds. */
  get currentMs(): number {
    return this.#nextMs;
  }

  /** Resets the delay back to the initial value (1 s). */
  reset(): void {
    this.#nextMs = this.#initialMs;
  }

  /** Computes the next jittered delay in milliseconds and advances the exponential schedule. */
  nextDelayMs(): number {
    const delay = jitteredDelay(this.#nextMs, this.#randomInt());
    this.#nextMs = Math.min(this.#nextMs * 2, this.#maxMs);
    return delay;
  }

  /**
   * Waits for the next jittered backoff interval on `clock`.
   * Resolves `true` if the wait elapsed, or `false` if `signal` aborted first.
   */
  async wait(clock: Clock, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    const delay = this.nextDelayMs();
    return sleepUnlessStopped(clock, signal, delay);
  }
}

/**
 * Waits `spanMs` on `clock`, resolving `false` immediately if `signal` is already aborted or
 * aborts while waiting (DegenView's `sleep_unless_stopped`).
 */
export async function sleepUnlessStopped(
  clock: Clock,
  signal: AbortSignal,
  spanMs: number,
): Promise<boolean> {
  if (signal.aborted) return false;
  try {
    await clock.sleep(spanMs, signal);
    return !signal.aborted;
  } catch {
    return false;
  }
}

/**
 * Calls `attempt` until it returns a defined value, waiting `everyMs` between tries on `clock`.
 * Resolves `undefined` when `signal` aborts before an answer arrives (`retry_until_shutdown`).
 */
export async function retryUntilStopped<T>(
  clock: Clock,
  signal: AbortSignal,
  everyMs: number,
  attempt: () => T | undefined | Promise<T | undefined>,
): Promise<T | undefined> {
  while (!signal.aborted) {
    const answer = await attempt();
    if (answer !== undefined) {
      return answer;
    }
    const keepGoing = await sleepUnlessStopped(clock, signal, everyMs);
    if (!keepGoing) {
      return undefined;
    }
  }
  return undefined;
}
