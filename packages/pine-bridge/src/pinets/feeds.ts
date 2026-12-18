// Feed store backing the Pine engine's `createFeed`, `spliceFeed`, `prependFeed` and `dropFeed`
// operations (`docs/pine-ts.md` §4.j). Bars arrive as the protocol's Float64Array bar block and
// are stored in strictly rising open-time order as PineTS `Kline`s; every fault is returned as an
// `EngineFault` value (`bad_bars` or `unknown_feed`).
import { BAR_STRIDE, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import type { EngineFault, FeedId, SymbolInfo } from '@md/protocol/pine';
import type { Kline } from 'pinets';

/**
 * Strictly typed PineTS `Kline` shape. Mirrors `pinets`'s `Kline` interface because `pinets`'s
 * bundled `.d.ts` uses extensionless relative imports that TypeScript `nodenext` cannot follow.
 */
export interface PineKline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
  quoteAssetVolume: number;
  numberOfTrades: number;
  takerBuyBaseAssetVolume: number;
  takerBuyQuoteAssetVolume: number;
  ignore: number | string;
}

/** Result of a feed-store operation: either a value or a typed `EngineFault`. */
export type FeedResult<T = void> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly fault: EngineFault };

/** A feed stored in `FeedStore`; `bars` reflects live splices and prepends at read time. */
export interface FeedEntry {
  readonly feed: FeedId;
  readonly symbol: SymbolInfo;
  readonly barSeconds: number | null;
  readonly bars: readonly (PineKline & Kline)[];
}

interface MutableFeedEntry {
  readonly feed: FeedId;
  readonly symbol: SymbolInfo;
  readonly barSeconds: number | null;
  bars: (PineKline & Kline)[];
}

function badBars(message: string): FeedResult<never> {
  return { ok: false, fault: { kind: 'bad_bars', message } };
}

function unknownFeed(feed: FeedId): FeedResult<never> {
  return { ok: false, fault: { kind: 'unknown_feed', message: `unknown feed "${feed}"` } };
}

/**
 * Decodes a protocol `Float64Array` bar block into PineTS `Kline`s, validating whole-bar length
 * and exact integer millisecond timestamps (`UNCONFIRMED_CLOSE_TIME` preserved for forming bars).
 */
export function decodeBarBlock(block: Float64Array): FeedResult<(PineKline & Kline)[]> {
  if (block.length % BAR_STRIDE !== 0) {
    return badBars(
      `bar block holds ${block.length} values, which is not a multiple of ${BAR_STRIDE}`,
    );
  }

  const count = block.length / BAR_STRIDE;
  const klines: (PineKline & Kline)[] = new Array(count);

  for (let i = 0; i < count; i += 1) {
    const offset = i * BAR_STRIDE;
    const openTime = block[offset] ?? Number.NaN;
    const rawCloseTime = block[offset + 1] ?? Number.NaN;

    if (!Number.isSafeInteger(openTime)) {
      return badBars(`bar ${i}: openTime ${openTime} is not a safe integer millisecond timestamp`);
    }

    let closeTime: number;
    if (rawCloseTime >= UNCONFIRMED_CLOSE_TIME) {
      closeTime = UNCONFIRMED_CLOSE_TIME;
    } else if (Number.isSafeInteger(rawCloseTime)) {
      closeTime = rawCloseTime;
    } else {
      return badBars(
        `bar ${i}: closeTime ${rawCloseTime} is not a safe integer millisecond timestamp`,
      );
    }

    klines[i] = {
      openTime,
      closeTime,
      open: block[offset + 2] ?? Number.NaN,
      high: block[offset + 3] ?? Number.NaN,
      low: block[offset + 4] ?? Number.NaN,
      close: block[offset + 5] ?? Number.NaN,
      volume: block[offset + 6] ?? Number.NaN,
      quoteAssetVolume: 0,
      numberOfTrades: 0,
      takerBuyBaseAssetVolume: 0,
      takerBuyQuoteAssetVolume: 0,
      ignore: 0,
    };
  }

  return { ok: true, value: klines };
}

/**
 * Checks that `bars` open in strictly rising time, each after `previousOpenTime` when given.
 * Live updates distinguish a tick from a new bar by open time, so duplicate timestamps are invalid.
 */
export function checkBarOrder(
  bars: readonly { readonly openTime: number }[],
  previousOpenTime?: number,
): FeedResult<void> {
  let prev = previousOpenTime;
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    if (bar === undefined) continue;
    if (prev !== undefined && bar.openTime <= prev) {
      return badBars(`bar ${i} does not open after the bar before it (${bar.openTime} <= ${prev})`);
    }
    prev = bar.openTime;
  }
  return { ok: true, value: undefined };
}

/**
 * In-memory store of chart feeds held as PineTS `Kline`s, maintaining strictly rising open times
 * across creates, tail splices, and historical prepends.
 */
export class FeedStore {
  readonly #feeds = new Map<FeedId, MutableFeedEntry>();

  /** Creates or replaces `feed` with `symbol` and `bars`. Leaves existing state unchanged on fault. */
  create(
    feed: FeedId,
    symbol: SymbolInfo,
    bars: Float64Array,
    barSeconds: number | null = null,
  ): FeedResult<number> {
    const decoded = decodeBarBlock(bars);
    if (!decoded.ok) return decoded;

    const ordered = checkBarOrder(decoded.value);
    if (!ordered.ok) return ordered;

    this.#feeds.set(feed, {
      feed,
      symbol,
      barSeconds,
      bars: decoded.value,
    });
    return { ok: true, value: decoded.value.length };
  }

  /** Replaces `feed`'s bars from index `from` onward with `bars`. */
  splice(feed: FeedId, from: number, bars: Float64Array): FeedResult<number> {
    const entry = this.#feeds.get(feed);
    if (entry === undefined) return unknownFeed(feed);

    if (!Number.isSafeInteger(from) || from < 0 || from > entry.bars.length) {
      return badBars(`splice index ${from} is out of bounds for feed length ${entry.bars.length}`);
    }

    const decoded = decodeBarBlock(bars);
    if (!decoded.ok) return decoded;

    const beforeOpenTime = from > 0 ? entry.bars[from - 1]?.openTime : undefined;
    const ordered = checkBarOrder(decoded.value, beforeOpenTime);
    if (!ordered.ok) return ordered;

    entry.bars.length = from;
    for (const bar of decoded.value) {
      entry.bars.push(bar);
    }
    return { ok: true, value: entry.bars.length };
  }

  /** Prepends older `bars` before `feed`'s first bar. Fails with `bad_bars` on any overlap. */
  prepend(feed: FeedId, bars: Float64Array): FeedResult<number> {
    const entry = this.#feeds.get(feed);
    if (entry === undefined) return unknownFeed(feed);

    const decoded = decodeBarBlock(bars);
    if (!decoded.ok) return decoded;

    const ordered = checkBarOrder(decoded.value);
    if (!ordered.ok) return ordered;

    const lastIncoming = decoded.value[decoded.value.length - 1];
    const firstExisting = entry.bars[0];
    if (
      lastIncoming !== undefined &&
      firstExisting !== undefined &&
      lastIncoming.openTime >= firstExisting.openTime
    ) {
      return badBars(
        `prepended bars must end before the feed's first bar (${lastIncoming.openTime} >= ${firstExisting.openTime})`,
      );
    }

    if (decoded.value.length > 0) {
      entry.bars = decoded.value.concat(entry.bars);
    }
    return { ok: true, value: entry.bars.length };
  }

  /** Drops `feed` from the store. */
  drop(feed: FeedId): FeedResult<void> {
    if (!this.#feeds.delete(feed)) {
      return unknownFeed(feed);
    }
    return { ok: true, value: undefined };
  }

  /** Looks up `feed` in the store. */
  get(feed: FeedId): FeedResult<FeedEntry> {
    const entry = this.#feeds.get(feed);
    if (entry === undefined) return unknownFeed(feed);
    return { ok: true, value: entry };
  }
}
