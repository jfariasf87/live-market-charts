// What every provider call takes and answers.
import type { ProviderError } from './error.ts';
import type { Lane } from './lanes.ts';

/**
 * How a call is made. Every request it sends waits in its provider's limiter on `lane`. Aborting
 * `signal` stops the call: it rejects with the signal's reason, which is not a provider failure.
 * DegenView runs a call on a worker of its provider's lane (`work_queue::submit_for`) and drops an
 * answer nobody waits for (`Pending`); here the caller names the lane and aborts what it no longer
 * needs.
 */
export interface FetchOptions {
  readonly lane: Lane;
  readonly signal?: AbortSignal;
}

/**
 * A call's answer, or why the provider gave none (DegenView's `Result<_, ProviderError>`). Failures
 * are values: a call rejects only when aborted, or on a fault of the code itself.
 */
export type ProviderResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ProviderError };
