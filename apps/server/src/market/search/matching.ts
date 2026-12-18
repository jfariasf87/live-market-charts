// Ported from DegenView src/service/market/{binance,okx,kraken,bybit}.rs (`matching_pairs`,
// Kraken's `alias`) (GPL-3.0-only).
// Which of a provider's listed markets a query finds. A query and every listed id/name are read as
// letters and digits, upper case (`search_rank::normalize`), so `btcusdt`, `BTC-USDT`, `btc/usdt`,
// `BTC USDT`, `Gold`, and `Samsung` match cleanly across spot, perp, FX and commodity catalogs.
import { normalizeSearchText } from '@md/core/market/search';
import type { SourceId } from '@md/protocol/base';
import type { MarketListing } from '@md/providers/provider';

/** Kraken's legacy names read as everyone else's (`alias`): XBT is BTC, XDG is DOGE. */
export function krakenAlias(text: string): string {
  return text.replaceAll('XBT', 'BTC').replaceAll('XDG', 'DOGE');
}

/** What a provider's list is searched for: the query normalised, Kraken's legacy names read. */
export function searchNeedle(source: SourceId, query: string): string {
  const needle = normalizeSearchText(query);
  return source === 'kraken' ? krakenAlias(needle) : needle;
}

/** Each list's searchable haystacks, normalised once: a list is searched on every keystroke. */
const normalizedHaystacks = new WeakMap<readonly MarketListing[], readonly string[]>();

function haystacksOf(listings: readonly MarketListing[]): readonly string[] {
  let haystacks = normalizedHaystacks.get(listings);
  if (haystacks === undefined) {
    haystacks = listings.map((listing) => {
      const id = normalizeSearchText(listing.market.symbol);
      const sym = normalizeSearchText(listing.symbol);
      const name = listing.name !== undefined ? normalizeSearchText(listing.name) : '';
      return `${id} ${sym} ${name}`;
    });
    normalizedHaystacks.set(listings, haystacks);
  }
  return haystacks;
}

/** The listed markets whose id, symbol or name contains `needle`, in the provider's order. */
export function matchingListings(
  listings: readonly MarketListing[],
  needle: string,
): MarketListing[] {
  const haystacks = haystacksOf(listings);
  return listings.filter((_, index) => (haystacks[index] ?? '').includes(needle));
}
