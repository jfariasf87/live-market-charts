// The priority lanes of the request limiter every provider call waits in.

/**
 * Who a provider request is for, highest priority first. One limiter per provider is shared by
 * every request to it (design §2); when several wait, a request of an earlier lane goes before any
 * of a later one, and requests of one lane go in the order they came.
 *
 * - `interactive`: someone is looking (a chart's history, a search, a quote request);
 * - `alerts`: the price and Pine alert runners, which work whether or not anyone is looking;
 * - `background`: what can wait (portfolio value history, market lists, cache warming).
 *
 * DegenView keeps a slow provider from holding everyone else up by giving it its own worker
 * (`work_queue::KRAKEN_LANE`, `submit_for`), and spaces its requests with
 * `net::rate_limit::RateLimiter`; a server that also runs alerts around the clock orders the
 * waiting requests by who they are for, so a chart never queues behind a history rebuild.
 */
export const LANES = ['interactive', 'alerts', 'background'] as const;
/** One of `LANES`. */
export type Lane = (typeof LANES)[number];

/** Negative when `a` goes before `b`, positive when after, zero for the same lane. */
export function compareLanes(a: Lane, b: Lane): number {
  return LANES.indexOf(a) - LANES.indexOf(b);
}
