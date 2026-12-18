// Ported from DegenView src/ui/chart/symbol_picker/list.rs (`name`, `subtitle`, `title_case`),
// search.rs (`market_kind`, `trading_kind`), mod.rs (`market_label`, `HINT_NAME_CHARS`) and
// src/workspace/chart/mod.rs (`picker_query`) (GPL-3.0-only).
// How the picker names a market, formats its subtitle (including underlying country/exchange
// without country flags), and labels its asset class and trading kind.
import { displaySymbol } from '@md/core/market/instrument';
import {
  searchResultAssetClass,
  searchResultCompany,
  searchResultTicker,
} from '@md/core/market/search';
import type { MarketRef } from '@md/protocol/base';
import type { AssetClass, MarketKind, SearchResult } from '@md/protocol/market';
import { en, type Messages } from '../../i18n/en.ts';
import { shortName } from './lookup.ts';

/** Legacy fallback label kept for existing references. */
export const MARKET_KIND_LABEL = 'Crypto';

/** Human-readable asset-class label shown on a search row's right column. */
export const ASSET_CLASS_LABELS: Readonly<Record<AssetClass, string>> = {
  crypto: 'Crypto',
  stock: 'Stock',
  etf: 'ETF',
  index: 'Index',
  commodity: 'Commodity',
  forex: 'Forex',
  prediction: 'Prediction',
};

/** How a market trades, for the detail panel and its "Also trades as" rows (`trading_kind`). */
export const TRADING_KIND_LABELS: Readonly<Record<MarketKind, string>> = {
  spot: 'Spot',
  perp: 'Perpetual',
  dex_pool: 'DEX',
  aggregate: 'Aggregate',
  stock: 'Stock',
  reference: 'Reference rate',
  prediction: 'Prediction',
  index: 'Index',
};

/** Right-hand kind label for `result`. */
export function marketKindLabel(result: SearchResult, m: Messages = en): string {
  return m.symbolSearch.assetClasses[searchResultAssetClass(result)];
}

/** The first line of a row: the market's own name (`list::name`). */
export function marketName(result: SearchResult): string {
  if (result.kind === 'prediction') return result.symbol;
  return searchResultTicker(result);
}

/** `wrapped-bitcoin` → `Wrapped Bitcoin` (`title_case`). */
export function titleCase(id: string): string {
  return id
    .split('-')
    .filter((word) => word !== '')
    .map((word) => {
      const [first = '', ...rest] = [...word];
      return first.toUpperCase() + rest.join('');
    })
    .join(' ');
}

/**
 * What the second line of a row says: company/name, pair, and underlying country/exchange
 * (2-letter codes only, never flags).
 */
export function subtitle(result: SearchResult): string {
  if (result.kind === 'prediction') {
    return result.event?.title ?? '';
  }
  const parts: string[] = [];
  const company = searchResultCompany(result);
  if (company !== undefined) {
    parts.push(company);
  } else if (result.base !== undefined && result.quote !== undefined) {
    parts.push(`${result.base} / ${result.quote}`);
  } else if (result.market.source === 'coin_gecko') {
    parts.push(titleCase(result.market.symbol));
  }
  if (result.country !== undefined) parts.push(result.country.toUpperCase());
  if (result.exchange !== undefined) parts.push(result.exchange);
  return parts.join(' · ');
}

/** The longest market name the footer's Return hint spells out (`HINT_NAME_CHARS`). */
const HINT_NAME_CHARS = 28;

/**
 * A market as the footer names it before it is picked: its venue and its name, a long name cut
 * (`market_label`).
 */
export function marketLabel(result: SearchResult): string {
  const name = marketName(result);
  const chars = [...name];
  const shown =
    chars.length > HINT_NAME_CHARS
      ? `${chars
          .slice(0, HINT_NAME_CHARS - 1)
          .join('')
          .trimEnd()}…`
      : name;
  return `${shortName(result.market.source)} · ${shown}`;
}

/**
 * What the picker searches for when it opens on a chart (DegenView's `Chart::picker_query`).
 */
export function pickerQuery(market: MarketRef): string {
  if (
    market.source === 'dex_screener' ||
    market.source === 'polymarket' ||
    market.source === 'kalshi'
  ) {
    return '';
  }
  return displaySymbol(market.source, market.symbol);
}
