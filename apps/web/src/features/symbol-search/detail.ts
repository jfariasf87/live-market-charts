// Ported from DegenView src/ui/chart/symbol_picker/detail.rs (`in_cents`, `amount`, `signed`,
// `change_text`, `trim_zeros`, `signed_percent`, `change_color`) and search.rs
// (`related_markets`, `RELATED_LIMIT`, `Related::get`) (GPL-3.0-only).
import { compact, fixed, price, unsignedZero } from '@md/core/format';
import { isDollarQuote, searchResultBaseAsset } from '@md/core/market/search';
import type { SourceId } from '@md/protocol/base';
import { isPredictionSource, type SearchResult } from '@md/protocol/market';

function inCents(source: SourceId, value: number): boolean {
  return Math.abs(value) >= 1_000 || (source === 'alpaca' && Math.abs(value) >= 1);
}

/** A price as the app writes one, probabilities in %, and shares to the cent. */
export function amount(source: SourceId, value: number): string {
  if (isPredictionSource(source)) {
    return `${fixed(value * 100, 1)}%`;
  }
  return inCents(source, value) && Math.abs(value) < 1_000 ? fixed(value, 2) : price(value);
}

export function trimZeros(text: string): string {
  const dot = text.indexOf('.');
  if (dot === -1) return text;
  return `${text.slice(0, dot)}.${text
    .slice(dot + 1)
    .replace(/0+$/, '')
    .padEnd(2, '0')}`;
}

export function signedChange(change: number, last: number, source: SourceId): string {
  const sign = change > 0 ? '+' : '';
  if (isPredictionSource(source)) {
    return `${sign}${fixed(change * 100, 1)} pts`;
  }
  const text =
    inCents(source, last) && Math.abs(change) < 1_000 ? fixed(change, 2) : trimZeros(price(change));
  return `${sign}${text}`;
}

export function signedPercent(percent: number): string {
  return `${percent > 0 ? '+' : ''}${fixed(percent, 2)}%`;
}

export function changeText(
  moved: string | null,
  percent: string,
  fits: (text: string) => boolean,
): string {
  if (moved === null) return percent;
  const both = `${moved} (${percent})`;
  return fits(both) ? both : percent;
}

export type ChangeTone = 'up' | 'down' | 'flat';

export function changeTone(change: number): ChangeTone {
  if (change > 0) return 'up';
  return change < 0 ? 'down' : 'flat';
}

/**
 * Compact dollar totals for prediction event stats: `$1.2M`, `$450.0K`, `$900`. The unit is the one
 * the rounded number reaches, so 999,950 reads `$1.0M` and 999.5 `$1.0K`, never `$1000.0K` or
 * `$1000`.
 */
export function compactDollars(dollars: number): string {
  const whole = fixed(dollars, 0);
  if (Math.abs(Number(whole)) < 1_000) return `$${unsignedZero(whole)}`;
  const reached = Math.abs(dollars) < 1_000 ? Math.sign(dollars) * 1_000 : dollars;
  return `$${compact(reached, (scaled) => fixed(scaled, 1))}`;
}

/** The exchanges whose dollar markets "Also trades as" lists, in their order. */
const EXCHANGES: readonly SourceId[] = [
  'binance',
  'binance_futures',
  'coinbase',
  'okx',
  'kraken',
  'bybit',
  'bybit_perp',
  'hyperliquid',
  'gate',
  'mexc',
];

const RELATED_LIMIT = 6;

export function relatedMarkets(results: readonly SearchResult[], asset: string): SearchResult[] {
  const wanted = asset.toUpperCase();
  return results
    .filter(
      (hit) =>
        EXCHANGES.includes(hit.market.source) &&
        searchResultBaseAsset(hit).toUpperCase() === wanted &&
        hit.quote !== undefined &&
        isDollarQuote(hit.quote),
    )
    .slice(0, RELATED_LIMIT + 1);
}

export function alsoTradesAs(related: readonly SearchResult[], of: SearchResult): SearchResult[] {
  return related.filter(
    (hit) => hit.market.source !== of.market.source || hit.market.symbol !== of.market.symbol,
  );
}
