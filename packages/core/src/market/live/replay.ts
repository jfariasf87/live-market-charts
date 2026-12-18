// The live bars that came while a REST request was out, laid over its answer. This app's own rule:
// DegenView's `mergeFetched` keeps only the newest live bar's open time, so a refill answer that
// ends before several live bars kept the newest and lost those between (the Astra review's first
// finding).
import type { Candle, EpochMs } from '@md/protocol/base';
import { lowerBoundOpenTime } from './live.ts';

/**
 * `fetched`, a REST answer, with `live` laid over it: the socket's newest state of each bar that
 * came while the request was out, by open time. A live bar replaces the answer's bar of its open
 * time, unless the answer's traded more (a bar's volume only grows, so that copy is the later
 * account of it, the rule `LiveFold` folds by), or takes its place among the answer's bars in
 * open-time order, so none is lost however many came. One older than the answer's first bar is
 * dropped: the answer is where the series starts again. Neither argument changes.
 */
export function replayLive(
  fetched: readonly Candle[],
  live: ReadonlyMap<EpochMs, Candle>,
): Candle[] {
  const out = fetched.map((candle) => ({ ...candle }));
  const first = out[0]?.openTime ?? Number.NEGATIVE_INFINITY;
  // Each goes in at its own open time, so the order they are taken in does not matter.
  for (const bar of live.values()) {
    if (bar.openTime < first) continue;
    const at = lowerBoundOpenTime(out, bar.openTime);
    const held = out[at];
    if (held === undefined || held.openTime !== bar.openTime) {
      out.splice(at, 0, { ...bar });
    } else if (bar.volume >= held.volume) {
      out[at] = { ...bar };
    }
  }
  return out;
}
