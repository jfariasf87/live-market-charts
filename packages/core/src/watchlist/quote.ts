// Ported from DegenView src/model/watchlist/quote.rs (GPL-3.0-only). Prices print at the chart's
// automatic precision (`@md/core/chart/format`), numbers through the shared `fixed`.
// What a watchlist row shows for one market: freshness, US market hours, the change against the
// provider's reference, and each column's text. A missing value stays absent so the row shows a
// dash, never zero.
import type { EpochMs, MarketRef, SourceId } from '@md/protocol/base';
import {
  isPredictionSource,
  type Quote,
  type QuoteFreshness,
  type QuoteReferenceKind,
  type VolumeUnit,
} from '@md/protocol/market';
import { autoPlaces, formatPrice, PRICE_FORMAT_AUTO, SMALL_BELOW } from '../chart/format/index.ts';
import {
  civilFromDays,
  compact,
  daysFromCivil,
  divEuclid,
  fixed,
  headline,
  printsNonZero,
  remEuclid,
  unsignedZero,
} from '../format/index.ts';

/** Text for a value the provider did not supply (`quote::MISSING`). */
export const MISSING = '–';

/** The longest `note` a protocol `Quote` carries. */
const MAX_NOTE_CHARS = 500;

/**
 * A provider's answer for one market, before it becomes a `Quote` (`quote::SourceQuote`): only
 * what the quote endpoints really return.
 */
export interface SourceQuote {
  readonly price: number;
  readonly previousDayPrice?: number | undefined;
  readonly volume24h?: number | undefined;
  readonly volumeUnit?: VolumeUnit | undefined;
  readonly timestampMs?: EpochMs | undefined;
}

/** The parts of a quote the column text and the sort read. */
export type QuoteValues = Pick<
  Quote,
  'last' | 'change' | 'changePercent' | 'volume24h' | 'volumeUnit'
>;

/** The freshness values that come with a price. */
export type PricedFreshness = Extract<QuoteFreshness, 'live' | 'stale' | 'market_closed'>;

/** Direction as a glyph, so it never rests on red and green alone (`quote::Direction`). */
export type QuoteDirection = 'up' | 'down' | 'flat';

// MARK: Change basis and freshness

/** What a source's change is measured against (`ChangeBasis::for_source`). */
export function changeBasisForSource(source: SourceId): QuoteReferenceKind {
  switch (source) {
    case 'binance':
    case 'coinbase':
    case 'okx':
    case 'kraken':
    case 'bybit':
    case 'gate':
    case 'mexc':
    case 'binance_futures':
    case 'bybit_perp':
    case 'hyperliquid':
    case 'coin_gecko':
    case 'dex_screener':
      return 'rolling_24h';
    case 'alpaca':
    case 'frankfurter':
      return 'previous_close';
    case 'polymarket':
    case 'kalshi':
    case 'coin_market_cap':
      return 'window';
  }
}

/** The change column's explanation (`ChangeBasis::label`). */
export function changeBasisLabel(basis: QuoteReferenceKind): string {
  switch (basis) {
    case 'rolling_24h':
      return 'Change over the last 24 hours';
    case 'previous_close':
      return 'Change since the previous close';
    case 'window':
      return "Change over the market's comparison window";
  }
}

/** The status column's text (`Freshness::label`). */
export function freshnessLabel(freshness: QuoteFreshness): string {
  switch (freshness) {
    case 'live':
      return 'Live';
    case 'stale':
      return 'Stale';
    case 'market_closed':
      return 'Market closed';
    case 'unavailable':
      return 'No quote';
    case 'unsupported':
      return 'No quotes for this market';
  }
}

/** Whether the price can be shown as current (`Freshness::is_current`). */
export function isFreshnessCurrent(freshness: QuoteFreshness): boolean {
  return freshness === 'live' || freshness === 'market_closed';
}

// MARK: Quotes

/** `note` cut to what a `Quote` holds, never splitting a character; absent when empty. */
function noteField(note: string | undefined): { readonly note?: string } {
  const trimmed = note?.trim() ?? '';
  if (trimmed.length === 0) {
    return {};
  }
  let end = 0;
  for (const char of trimmed) {
    if (end + char.length > MAX_NOTE_CHARS) {
      break;
    }
    end += char.length;
  }
  return { note: trimmed.slice(0, end) };
}

/** No quote has arrived for `market` (`WatchlistQuote::default`). */
export function unavailableQuote(market: MarketRef, note?: string): Quote {
  return { market, freshness: 'unavailable', ...noteField(note) };
}

/** The provider has no quotes for `market`; `note` says why (`WatchlistQuote::unsupported`). */
export function unsupportedQuote(market: MarketRef, note?: string): Quote {
  return { market, freshness: 'unsupported', ...noteField(note) };
}

/**
 * The same quote re-labelled, for the last known value of a source that stopped answering
 * (`WatchlistQuote::with_freshness`). Only a quote with a price can take a priced freshness; one
 * without stays as it is.
 */
export function withQuoteFreshness(quote: Quote, freshness: PricedFreshness): Quote {
  return quote.last === undefined ? quote : { ...quote, freshness };
}

/**
 * A provider's answer as a `Quote` (`WatchlistQuote::from_source`). The change is measured against
 * the provider's own reference (the price 24 hours ago, or the previous close for stocks); with no
 * usable reference it stays absent rather than being guessed from other data. A prediction
 * market's move is in percentage points of probability.
 *
 * What a `Quote` cannot hold is left out where DegenView would carry it: a price that is not a
 * finite number makes the quote `unavailable`, a negative reference probability or a change that
 * overflows is no change, and a volume that is negative or not finite is no volume.
 */
export function quoteFromSource(
  market: MarketRef,
  quote: SourceQuote,
  receivedAtMs: EpochMs,
): Quote {
  if (!Number.isFinite(quote.price)) {
    return unavailableQuote(market);
  }
  const previous = quote.previousDayPrice;
  let move: { readonly change: number; readonly changePercent: number } | undefined;
  if (previous !== undefined && Number.isFinite(previous)) {
    if (isPredictionSource(market.source)) {
      if (previous >= 0) {
        const delta = quote.price - previous;
        // Percentage points of probability.
        move = { change: delta, changePercent: delta * 100 };
      }
    } else if (previous > 0) {
      move = {
        change: quote.price - previous,
        changePercent: (quote.price / previous - 1) * 100,
      };
    }
  }
  if (
    move !== undefined &&
    !(Number.isFinite(move.change) && Number.isFinite(move.changePercent))
  ) {
    move = undefined;
  }
  const volume = quote.volume24h;
  const hasVolume = volume !== undefined && Number.isFinite(volume) && volume >= 0;
  return {
    market,
    freshness: evaluateFreshness(market.source, receivedAtMs, receivedAtMs),
    last: quote.price,
    ...(move !== undefined && previous !== undefined
      ? {
          change: move.change,
          changePercent: move.changePercent,
          reference: { kind: changeBasisForSource(market.source), price: previous },
        }
      : {}),
    ...(hasVolume ? { volume24h: volume } : {}),
    ...(hasVolume && quote.volumeUnit !== undefined ? { volumeUnit: quote.volumeUnit } : {}),
    time: quote.timestampMs ?? receivedAtMs,
  };
}

// MARK: Freshness and US market hours

/** Seconds between refreshes of a source while a watchlist is visible (`refresh_interval_secs`). */
export function refreshIntervalSecs(source: SourceId): number {
  switch (source) {
    case 'binance':
    case 'coinbase':
    case 'okx':
    case 'kraken':
    case 'bybit':
    case 'gate':
    case 'mexc':
    case 'binance_futures':
    case 'bybit_perp':
    case 'hyperliquid':
    case 'alpaca':
      return 5;
    case 'dex_screener':
      return 10;
    case 'coin_gecko':
    case 'polymarket':
    case 'kalshi':
      return 30;
    case 'frankfurter':
      return 300;
    case 'coin_market_cap':
      return 0;
  }
}

/**
 * How long after its last refresh a price is still shown as current (`maximum_age_secs`): a few
 * poll intervals, so one missed round does not dim a row but a real outage does.
 */
export function maximumAgeSecs(source: SourceId): number {
  switch (source) {
    case 'binance':
    case 'okx':
    case 'kraken':
    case 'bybit':
    case 'gate':
    case 'mexc':
    case 'binance_futures':
    case 'bybit_perp':
    case 'hyperliquid':
    case 'alpaca':
      return 45;
    case 'dex_screener':
      return 60;
    // Coinbase is refreshed from REST every 30 seconds when the socket has been quiet.
    case 'coinbase':
      return 90;
    case 'coin_gecko':
    case 'polymarket':
    case 'kalshi':
      return 120;
    case 'frankfurter':
      return 86_400;
    case 'coin_market_cap':
      return 0;
  }
}

/**
 * `stale` once the last refresh is older than the source's window; a stock outside US hours reads
 * `market_closed` (its last price is the close, still current); else `live`
 * (`evaluate_freshness`).
 */
export function evaluateFreshness(
  source: SourceId,
  receivedAtMs: number,
  nowMs: number,
): PricedFreshness {
  if (nowMs - receivedAtMs > maximumAgeSecs(source) * 1_000) {
    return 'stale';
  }
  if (source === 'alpaca' && !isUsMarketOpen(nowMs)) {
    return 'market_closed';
  }
  return 'live';
}

/** Days since the epoch of the `nth` Sunday of a month (`quote::nth_sunday`). */
export function nthSunday(year: number, month: number, nth: number): number {
  const first = daysFromCivil(year, month, 1);
  // Sunday is weekday 6 with Monday = 0.
  const weekday = remEuclid(first + 3, 7);
  return first + remEuclid(6 - weekday, 7) + (nth - 1) * 7;
}

/**
 * UTC offset of America/New_York at `epochMs` (`quote::eastern_offset_secs`): -5h, or -4h during
 * US daylight time (02:00 local on the second Sunday of March to 02:00 on the first Sunday of
 * November).
 */
export function easternOffsetSecs(epochMs: number): number {
  const seconds = divEuclid(epochMs, 1_000);
  const [year] = civilFromDays(divEuclid(seconds, 86_400));
  // Transitions in UTC: 02:00 EST = 07:00 UTC (spring); 02:00 EDT = 06:00 UTC (autumn).
  const spring = nthSunday(year, 3, 2) * 86_400 + 7 * 3_600;
  const autumn = nthSunday(year, 11, 1) * 86_400 + 6 * 3_600;
  return seconds >= spring && seconds < autumn ? -4 * 3_600 : -5 * 3_600;
}

/**
 * Regular US session, Monday to Friday 9:30 to 16:00 Eastern (`is_us_market_open`). Holidays are
 * not modelled, so on one a stock reads live at its last close.
 */
export function isUsMarketOpen(epochMs: number): boolean {
  const local = divEuclid(epochMs, 1_000) + easternOffsetSecs(epochMs);
  const days = divEuclid(local, 86_400);
  // 1970-01-01 was a Thursday; 0 = Monday.
  const weekday = remEuclid(days + 3, 7);
  if (weekday >= 5) {
    return false;
  }
  const minutes = Math.floor(remEuclid(local, 86_400) / 60);
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

// MARK: Column text

/** The glyph a direction shows beside the change (`Direction::glyph`). */
export function directionGlyph(direction: QuoteDirection): string {
  switch (direction) {
    case 'up':
      return '▲';
    case 'down':
      return '▼';
    case 'flat':
      return '';
  }
}

/** Which way the market moved, by the percent change or else the change (`quote::direction`). */
export function quoteDirection(quote: QuoteValues | undefined): QuoteDirection {
  const value = quote?.changePercent ?? quote?.change;
  if (value !== undefined && value > 0) {
    return 'up';
  }
  if (value !== undefined && value < 0) {
    return 'down';
  }
  return 'flat';
}

function isProbability(source: SourceId | undefined): boolean {
  return source !== undefined && isPredictionSource(source);
}

/** `text` (a magnitude) with the sign of `value`; a value that prints as zero has none (V7.7). */
function withSign(value: number, text: string): string {
  if (!printsNonZero(text)) {
    return text;
  }
  return `${value < 0 ? '-' : '+'}${text}`;
}

/**
 * A change in price with the decimals its price is shown with (V7.1): beside a last price of
 * `67,432.19` a move reads `-12.50`, never `-12.5000`. Without a price to go by, or beside one
 * small enough to count its zeros, the change takes the places of its own size.
 */
function signedChange(
  value: number,
  source: SourceId | undefined,
  last: number | undefined,
): string {
  const magnitude = Math.abs(value);
  if (isProbability(source)) {
    return `${withSign(value, fixed(magnitude * 100, 1))} pp`;
  }
  const beside = last === undefined ? Number.NaN : Math.abs(last);
  const text =
    Number.isFinite(beside) && beside >= SMALL_BELOW
      ? formatPrice({ decimals: autoPlaces(beside), small: 'decimals' }, magnitude)
      : formatPrice(PRICE_FORMAT_AUTO, magnitude);
  return withSign(value, text);
}

/** The last price at automatic precision, a probability in percent (`quote::last_text`). */
export function lastText(quote: QuoteValues | undefined, source: SourceId | undefined): string {
  if (quote?.last === undefined) {
    return MISSING;
  }
  // `headline` clamps a probability to 0…100 percent, as `quote::probability_text` does.
  return isProbability(source)
    ? headline(quote.last, true)
    : formatPrice(PRICE_FORMAT_AUTO, quote.last);
}

/**
 * `+12.50` / `-0.003140`: signed, with the decimals the last price is shown with; `+7.0 pp` for
 * probabilities (`quote::change_text`). DegenView gives a change the places of its own size.
 */
export function changeText(quote: QuoteValues | undefined, source: SourceId | undefined): string {
  if (quote?.change === undefined) {
    return MISSING;
  }
  return signedChange(quote.change, source, quote.last);
}

/**
 * `-1.23%`; prediction markets move in percentage points of probability, not percent of a price
 * (`quote::percent_text`).
 */
export function percentText(quote: QuoteValues | undefined, source: SourceId | undefined): string {
  if (quote?.changePercent === undefined) {
    return MISSING;
  }
  if (isProbability(source) && quote.change !== undefined) {
    return signedChange(quote.change, source, quote.last);
  }
  return `${withSign(quote.changePercent, fixed(Math.abs(quote.changePercent), 2))}%`;
}

/** `$5.6M` for a volume in the quote currency, `1.23K` otherwise (`quote::volume_text`). */
export function volumeText(quote: QuoteValues | undefined): string {
  if (quote?.volume24h === undefined) {
    return MISSING;
  }
  const text = compactNumber(quote.volume24h);
  return quote.volumeUnit === 'quote' ? `$${text}` : text;
}

/** At most two decimals, trailing zeros dropped, no minus on a zero (`quote::trimmed`). */
function trimmed(value: number): string {
  const text = fixed(value, 2);
  return unsignedZero(text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text);
}

/**
 * `1234` → `1.23K`, `5600000` → `5.6M` (`quote::compact_number`), in the unit the rounded number
 * reaches: `999999` → `1M`, where DegenView writes `1000K`.
 */
export function compactNumber(value: number): string {
  return compact(value, trimmed);
}
