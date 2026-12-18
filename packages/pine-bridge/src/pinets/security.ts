// Secondary market-data provider for PineTS `request.security` calls over the host's
// `SecurityDataSource` (`docs/pine-ts.md` §4.j "Secondary requests"), the chart's own market
// folded from its feed, and the watch that tells a tick whose secondary data changed since the
// run it holds, and how.
import { foldBase, foldCandles } from '@md/core/market/bucket';
import { sourceFromWatchlistSlug } from '@md/core/market/instrument';
import { nominalMs, timeframeLabel } from '@md/core/market/timeframe';
import { BAR_STRIDE, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import type { ChartSpan, SecurityDataSource, SecurityRequest } from '@md/protocol/pine';
import type { Kline } from 'pinets';
import { decodeBarBlock, type FeedEntry, type PineKline } from './feeds.ts';
import { type BarTiming, feedBarSeconds, fromPineTsTimeframe, timeframeOf } from './timeframes.ts';

/** Function fulfilling a PineTS secondary `(symbol, tf, limit, sDate, eDate)` data request. */
export type SecondaryProvider = (
  symbol: string,
  timeframe: string,
  limit?: number,
  sDate?: number,
  eDate?: number,
) => Promise<(PineKline & Kline)[]>;

/** Configuration for `createSecondaryProvider`. */
export interface SecondaryProviderOptions {
  readonly source: SecurityDataSource;
  /** Chart's exchange prefix (e.g. `'BINANCE'`), used to qualify bare symbols. */
  readonly exchange: string;
  /** Returns the chart's current span at call time, or `null` when the chart has no bars. */
  readonly chartSpan: () => ChartSpan | null;
  /** Observer called when `source.candles` throws or returns a malformed bar block. */
  readonly onError?: (error: unknown, request: SecurityRequest) => void;
}

/** Extracts the exchange prefix before the first `:` of a `PREFIX:TICKER` id, or `''`. */
export function exchangePrefixOf(tickerId: string): string {
  const colon = tickerId.indexOf(':');
  return colon > 0 ? tickerId.slice(0, colon) : '';
}

/**
 * Qualifies a secondary symbol against the chart's exchange: bare symbols (`ETHUSDT`, or
 * pool-style `eth:0xabc` whose leading segment is not a provider slug) become `${exchange}:${S}`;
 * a symbol that already starts with a known provider slug is kept as-is.
 */
export function qualifySecondarySymbol(symbol: string, exchange: string): string {
  const colon = symbol.indexOf(':');
  if (colon > 0 && sourceFromWatchlistSlug(symbol.slice(0, colon)) !== undefined) {
    return symbol;
  }
  return exchange.length > 0 ? `${exchange}:${symbol}` : symbol;
}

/**
 * Filters `bars` by `[sDate, eDate]` on `openTime` (inclusive) and keeps the newest `limit` bars
 * when `limit` is a positive finite number.
 */
export function filterKlines(
  bars: readonly (PineKline & Kline)[],
  limit?: number,
  sDate?: number,
  eDate?: number,
): (PineKline & Kline)[] {
  const hasStart = sDate !== undefined && Number.isFinite(sDate);
  const hasEnd = eDate !== undefined && Number.isFinite(eDate);
  let picked =
    hasStart || hasEnd
      ? bars.filter(
          (bar) => (!hasStart || bar.openTime >= sDate) && (!hasEnd || bar.openTime <= eDate),
        )
      : bars.slice();

  if (limit !== undefined && Number.isFinite(limit) && limit > 0) {
    const max = Math.trunc(limit);
    if (max > 0 && picked.length > max) {
      picked = picked.slice(picked.length - max);
    }
  }

  return picked;
}

/**
 * Computes the chart's `ChartSpan` from its bars and optional `barSeconds`:
 * `startMs` is the first bar's open, `endMs` is the last bar's close (`openTime + spacingMs` while
 * it carries `UNCONFIRMED_CLOSE_TIME`), and `spacingMs` is the feed's bar length in ms.
 */
export function chartSpanOf(
  bars: readonly BarTiming[],
  barSeconds?: number | null,
): ChartSpan | null {
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (first === undefined || last === undefined) return null;

  const seconds = feedBarSeconds(bars, barSeconds);
  const spacingMs = seconds !== null ? Math.round(seconds * 1_000) : 0;
  const rawEnd =
    last.closeTime === UNCONFIRMED_CLOSE_TIME ? last.openTime + spacingMs : last.closeTime;
  const endMs = Math.max(first.openTime, rawEnd);

  return {
    startMs: first.openTime,
    endMs,
    spacingMs,
  };
}

/**
 * Builds the secondary data provider translating PineTS's `(S, tf, limit, sDate, eDate)` calls
 * into protocol `SecurityRequest`s against `options.source`.
 */
export function createSecondaryProvider(options: SecondaryProviderOptions): SecondaryProvider {
  const { source, exchange, chartSpan, onError } = options;

  return async (
    symbol: string,
    timeframe: string,
    limit?: number,
    sDate?: number,
    eDate?: number,
  ): Promise<(PineKline & Kline)[]> => {
    const trimmedSymbol = symbol.trim();
    if (trimmedSymbol.length === 0) return [];

    const parsed = fromPineTsTimeframe(timeframe);
    if (parsed === null || parsed.timeframe === null) {
      return [];
    }

    const recentBars =
      limit !== undefined && Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 0;

    const request: SecurityRequest = {
      symbol: qualifySecondarySymbol(trimmedSymbol, exchange),
      intervalSeconds: parsed.seconds,
      timeframe: parsed.timeframe,
      recentBars,
      span: chartSpan(),
    };

    let block: Float64Array | null;
    try {
      block = await source.candles(request);
    } catch (error) {
      onError?.(error, request);
      return [];
    }

    if (block === null || block.length === 0) {
      return [];
    }

    const decoded = decodeBarBlock(block);
    if (!decoded.ok) {
      onError?.(decoded.fault, request);
      return [];
    }

    return filterKlines(decoded.value, limit, sDate, eDate);
  };
}

// MARK: What a run was answered

/** One `request.security` series a run was answered with: by the source, or from the feed. */
interface Answered {
  readonly request: SecurityRequest;
  block: Float64Array | null;
}

/** The chart's own market at a coarser timeframe, folded from the feed (`ownMarketBars`). */
interface Folded {
  readonly tickerId: string;
  readonly timeframe: string;
  bars: Float64Array;
}

/**
 * The answers a run's `request.security` calls got, by request. PineTS's `updateTail` keeps a
 * secondary context's last result even when its source answers with changed candles (the chart
 * accuracy review's R2), so a tick never brings a secondary context forward itself: before the
 * tick, `recheckSecondaries` asks each series again. One the same leaves the contexts be; one
 * that changed at its tail only has them made again on the tick's own bar, over the new data
 * (R15), and one that changed anywhere else runs the script in full. During the tick its own
 * calls are compared with what was recorded: an answer that moved between runs it in full too.
 */
export interface SecondaryWatch {
  readonly answers: Map<string, Answered>;
  readonly folds: Map<string, Folded>;
  /** `true` while a tick runs: its answers are compared, not recorded. */
  comparing: boolean;
  /** A tick was answered with something the run it holds was not. */
  changed: boolean;
}

/** A watch with nothing recorded. */
export function newSecondaryWatch(): SecondaryWatch {
  return { answers: new Map(), folds: new Map(), comparing: false, changed: false };
}

/**
 * Whether a script reads its `request.security` data in a way a context made again on the tick's
 * bar cannot keep: with `lookahead_on` (bars before the tick read the forming bar), `gaps_on` (a
 * context's first read is na) or `calc_bars_count` (a set number of bars, the oldest dropping).
 * Its secondary data runs it in full whenever it changes.
 */
export function readsSecondaryWhole(source: string): boolean {
  return /\b(?:lookahead_on|gaps_on|calc_bars_count)\b/.test(source);
}

/**
 * Whether `next` is `held` changed at its tail only: the same bars, bit for bit, up to and
 * without the last one `held` has, which may change, and any number after it.
 */
export function changedAtTail(held: Float64Array | null, next: Float64Array | null): boolean {
  if (held === null || next === null) return false;
  const kept = held.length - BAR_STRIDE;
  if (kept < 0 || next.length < held.length) return false;
  for (let i = 0; i < kept; i += 1) {
    if (!Object.is(held[i], next[i])) return false;
  }
  return true;
}

/** How a tick's secondary data stands against the run it would bring forward. */
export type SecondaryRecheck = 'same' | 'tail' | 'changed';

/**
 * Asks every series `watch` recorded again, the source's of `source` and the feed's own folded
 * from `feed`, before a tick, and records what changed at the tail. `whole`: any change is
 * `changed` (`readsSecondaryWhole`). A source that fails is `changed`: the full run says so.
 */
export async function recheckSecondaries(
  watch: SecondaryWatch,
  source: SecurityDataSource | undefined,
  feed: FeedEntry,
  whole: boolean,
): Promise<SecondaryRecheck> {
  let outcome: SecondaryRecheck = 'same';
  const take = (held: Float64Array | null, next: Float64Array | null): boolean => {
    if (sameBlock(held, next)) return true;
    if (whole || !changedAtTail(held, next)) return false;
    outcome = 'tail';
    return true;
  };
  for (const answered of watch.answers.values()) {
    if (source === undefined) return 'changed';
    let next: Float64Array | null;
    try {
      next = await source.candles(answered.request);
    } catch {
      return 'changed';
    }
    if (!take(answered.block, next)) return 'changed';
    answered.block = next === null ? null : next.slice();
  }
  for (const folded of watch.folds.values()) {
    const next = ownMarketBars(feed, folded.tickerId, folded.timeframe);
    if (next === null || !take(folded.bars, next)) return 'changed';
    folded.bars = next;
  }
  return outcome;
}

/**
 * `request.security` of the chart's own market at a timeframe its bars fold into (R15): its
 * bars folded from the feed's, as a bar block, so they move with every tick of the chart; `null`
 * for another market, a timeframe the feed's bars do not nest in, the chart's own timeframe or a
 * finer one, or a chart drawn from bars it builds (Heikin Ashi, Renko: `SymbolInfo.chart`), whose
 * own market at another timeframe is the market's candles, not the chart's bars. The first bucket
 * is left out where the feed starts inside it.
 */
export function ownMarketBars(
  feed: FeedEntry,
  tickerId: string,
  timeframe: string,
): Float64Array | null {
  if (feed.symbol.chart !== 'standard') return null;
  if (
    qualifySecondarySymbol(tickerId, exchangePrefixOf(feed.symbol.tickerId)) !==
    feed.symbol.tickerId
  ) {
    return null;
  }
  const target = fromPineTsTimeframe(timeframe)?.timeframe ?? null;
  const seconds = feedBarSeconds(feed.bars, feed.barSeconds);
  const own = seconds === null ? null : timeframeOf(seconds);
  if (target === null || own === null || nominalMs(target) <= nominalMs(own)) return null;
  if (foldBase(target, [own]) !== timeframeLabel(own)) return null;
  const folded = foldCandles(feed.bars, target, true);
  const block = new Float64Array(folded.length * BAR_STRIDE);
  folded.forEach((bar, index) => {
    block.set(
      [bar.openTime, bar.closeTime, bar.open, bar.high, bar.low, bar.close, bar.volume],
      index * BAR_STRIDE,
    );
  });
  return block;
}

function sameBlock(a: Float64Array | null, b: Float64Array | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

/** `source`, its answers recorded in (or, while a tick runs, compared with) `watch`. */
export function watchedSource(
  source: SecurityDataSource,
  watch: SecondaryWatch,
): SecurityDataSource {
  return {
    async candles(request) {
      const block = await source.candles(request);
      const key = JSON.stringify(request);
      if (watch.comparing) {
        const known = watch.answers.get(key);
        if (known === undefined || !sameBlock(known.block, block)) watch.changed = true;
      } else {
        watch.answers.set(key, { request, block: block === null ? null : block.slice() });
      }
      return block;
    },
  };
}
