// Ported from DegenView src/host/pine/subscription.rs (`RunKey`, `ChartRun`, `symbol_info`) and
// src/ui/chart/card/body.rs (`symbol_info`, `source_bar_seconds`) (GPL-3.0-only).
// What a Pine alert runs over and what it runs: the feed it shares with every alert on the same
// market, timeframe and construction, and the script instance that is its own.
import { chartKindOf } from '@md/core/chart/kind';
import {
  buildWith,
  type Construction,
  constructionOf,
  syntheticCandles,
} from '@md/core/chart/synthetic';
import { marketKey } from '@md/core/market/instrument';
import { nominalMs, timeframeLabel } from '@md/core/market/timeframe';
import type { PineAlert, PineAlertConstruction } from '@md/protocol/alert';
import {
  type Candle,
  type EpochMs,
  type MarketRef,
  SOURCE_SLUGS,
  type Timeframe,
  UNCONFIRMED_CLOSE_TIME,
} from '@md/protocol/base';
import type { ChartStyle } from '@md/protocol/layout';
import type { Diagnostic, InputValues, RunFailureCode, SymbolInfo } from '@md/protocol/pine';

/**
 * The bars a set of alerts runs over: one market at one timeframe, drawn from its candles or built
 * by one construction. Alerts with the same key share one engine feed, one bus lease and one
 * history; a construction that differs only in colours is the same construction.
 */
export interface FeedSpec {
  readonly key: string;
  readonly market: MarketRef;
  readonly timeframe: Timeframe;
  /** `null` for a feed of the market's own candles (`ChartRun::default`). */
  readonly construction: Construction | null;
}

/** The chart style a stored construction stands for: its settings under its type's key. */
function styleOf(construction: PineAlertConstruction): ChartStyle {
  switch (construction.chartType) {
    case 'heikin_ashi':
      return construction.settings === undefined ? {} : { heikinAshi: construction.settings };
    case 'renko':
      return construction.settings === undefined ? {} : { renko: construction.settings };
    case 'line_break':
      return construction.settings === undefined ? {} : { lineBreak: construction.settings };
    case 'kagi':
      return construction.settings === undefined ? {} : { kagi: construction.settings };
    case 'point_and_figure':
      return construction.settings === undefined ? {} : { pointFigure: construction.settings };
    case 'range':
      return construction.settings === undefined ? {} : { range: construction.settings };
  }
}

/**
 * Whether the server runs the alert's script (`PineAlertSubscription::is_active`): only an active
 * alert; a paused, spent or failed one is silent until it is resumed.
 */
export function isActive(alert: Pick<PineAlert, 'state'>): boolean {
  return alert.state === 'active';
}

/** The feed `alert` runs over. */
export function feedSpecOf(
  alert: Pick<PineAlert, 'market' | 'timeframe' | 'construction'>,
): FeedSpec {
  const timeframe = timeframeLabel(alert.timeframe);
  const construction =
    alert.construction === undefined
      ? null
      : constructionOf(alert.construction.chartType, styleOf(alert.construction));
  return {
    key: JSON.stringify([marketKey(alert.market), timeframe, construction]),
    market: alert.market,
    timeframe,
    construction,
  };
}

/** `inputs` as one string, whatever order its keys were written in. */
function canonicalInputs(inputs: InputValues): string {
  return JSON.stringify(Object.entries(inputs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * What a running instance was built from (`RunKey`): its feed, source and inputs. Any difference
 * means the instance is stale and starts over, silently, as DegenView's host rebuilds a controller
 * without notifying for the history it replays. A note, delivery or frequency change keeps it.
 */
export function runKeyOf(
  alert: Pick<PineAlert, 'market' | 'timeframe' | 'construction' | 'source' | 'inputs'>,
): string {
  return JSON.stringify([feedSpecOf(alert).key, alert.source, canonicalInputs(alert.inputs)]);
}

/**
 * What a script's `syminfo.*` and `chart.is_*` read for the market and its construction, as the
 * chart the alert was armed on gave them (`body::symbol_info`): the ticker, `SLUG:ticker`, USD,
 * `stock` for Alpaca and `crypto` for every other provider, and no base currency.
 */
export function symbolInfoFor(spec: FeedSpec): SymbolInfo {
  const { market, construction } = spec;
  return {
    ticker: market.symbol,
    tickerId: `${SOURCE_SLUGS[market.source]}:${market.symbol}`,
    currency: 'USD',
    kind: market.source === 'alpaca' ? 'stock' : 'crypto',
    baseCurrency: null,
    chart: construction === null ? 'standard' : chartKindOf(construction.kind),
  };
}

/**
 * The bar length a constructed feed's scripts read (`ChartRun::feed`): the newest candle's, which
 * the bars that follow price cannot tell from their own times; the timeframe's nominal length
 * before there is a candle. `null` for a feed of candles, whose times say it.
 */
export function barSecondsOf(spec: FeedSpec, candles: readonly Candle[]): number | null {
  if (spec.construction === null) return null;
  const last = candles.at(-1);
  if (last !== undefined && last.closeTime !== UNCONFIRMED_CLOSE_TIME) {
    const seconds = Math.round((last.closeTime - last.openTime + 1) / 1000);
    if (seconds > 0) return seconds;
  }
  return nominalMs(spec.timeframe) / 1000;
}

/** The bars scripts on the feed run over at `nowMs`: the candles, or what the construction builds. */
export function barsOf(spec: FeedSpec, candles: readonly Candle[], nowMs: EpochMs): Candle[] {
  if (spec.construction === null) return [...candles];
  return syntheticCandles(buildWith(spec.construction, candles, nowMs));
}

function sameCandle(a: Candle, b: Candle): boolean {
  return (
    a.openTime === b.openTime &&
    a.closeTime === b.closeTime &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.volume === b.volume
  );
}

/**
 * The first index where `next` differs from `held`: the `from` of the splice that makes the
 * engine's feed `next`. Equal to both lengths when nothing changed.
 */
export function firstDifference(held: readonly Candle[], next: readonly Candle[]): number {
  const shared = Math.min(held.length, next.length);
  for (let index = 0; index < shared; index += 1) {
    const a = held[index];
    const b = next[index];
    if (a === undefined || b === undefined || !sameCandle(a, b)) return index;
  }
  return shared;
}

/** What a failed alert's `error` says about a diagnostic: the message and where. */
export function diagnosticMessage(diagnostic: Diagnostic): string {
  const line = diagnostic.range.start.line;
  const where = line > 0 ? `Line ${line}: ` : '';
  return `${where}${diagnostic.message} (${diagnostic.code})`;
}

/** What a failed alert's `error` says when the engine could not run its script. */
export const RUN_FAILURE_MESSAGES: Readonly<Record<RunFailureCode, string>> = {
  compile: 'The script no longer compiles.',
  trap: 'The script crashed the Pine engine.',
  deadline: 'The script took too long to run.',
  'data-exhausted': 'The script kept asking for market data that could not be provided.',
};

/** `text` cut to at most `max` UTF-16 code units, never inside a surrogate pair. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = 0;
  for (const char of text) {
    if (end + char.length > max) break;
    end += char.length;
  }
  return text.slice(0, end);
}
