// Ported from DegenView src/service/watchlist_quotes/book.rs (GPL-3.0-only).
import { marketKey } from '@md/core/market/instrument';
import type { MarketRef } from '@md/protocol/base';
import type { Quote } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { QuoteBook } from './book.ts';

const quote = (market: MarketRef, last: number): Quote => ({ market, freshness: 'live', last });

describe('the quote book', () => {
  it('clones_share_quotes_and_unchanged_writes_do_not_bump_the_revision', () => {
    const heard: Quote[][] = [];
    const book = new QuoteBook((changed) => heard.push([...changed]));
    const btc: MarketRef = { source: 'binance', symbol: 'btcusdt' };
    expect(book.get(marketKey(btc))).toBeUndefined();

    const update = () => new Map([[marketKey(btc), quote(btc, 1)]]);
    expect(book.apply(update())).toBe(true);
    expect(book.get(marketKey(btc))?.last).toBe(1);
    expect(book.revision).toBe(1);

    expect(book.apply(update()), 'same quote again is not a change').toBe(false);
    expect(book.revision).toBe(1);

    expect(book.apply(new Map([[marketKey(btc), quote(btc, 2)]]))).toBe(true);
    expect(book.revision).toBe(2);
    // The listener heard each real change once, and nothing for the repeat.
    expect(heard.map((changed) => changed.map((each) => each.last))).toEqual([[1], [2]]);
  });

  it('removing_forgets_quotes_and_bumps_the_revision_only_when_one_was_held', () => {
    const book = new QuoteBook();
    const btc: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
    book.apply(new Map([[marketKey(btc), quote(btc, 1)]]));
    const revision = book.revision;
    expect(book.remove(['BINANCE:ETHUSDT'])).toBe(false);
    expect(book.revision).toBe(revision);
    expect(book.remove([marketKey(btc)])).toBe(true);
    expect(book.get(marketKey(btc))).toBeUndefined();
    expect(book.revision).toBe(revision + 1);
  });

  it('lookup_is_case_insensitive_where_the_provider_is', () => {
    const book = new QuoteBook();
    const upper: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
    book.apply(new Map([[marketKey(upper), quote(upper, 5)]]));
    expect(book.get(marketKey({ source: 'binance', symbol: 'btcusdt' }))).toBeDefined();
  });
});
