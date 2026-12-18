// Test support for the paper and portfolio services: a quotes service a test sets prices on, which
// counts the leases held and the markets asked for; a candle service serving the candles a test
// gives it; and quotes and candles easy to write. Only tests import it.
import { marketKey } from '@md/core/market/instrument';
import { unavailableQuote } from '@md/core/watchlist';
import type { Candle, EpochMs, MarketRef, Timeframe } from '@md/protocol/base';
import type { CandlesPage, CandlesQuery, Quote } from '@md/protocol/market';
import type { ProviderResult } from '@md/providers/provider';
import type { CandleService, Lease, QuotesService } from '../../contracts/market.ts';

/** A live quote of `market` at `last`, stamped `time`. */
export function quoteOf(market: MarketRef, last: number, time: EpochMs): Quote {
  return { market, freshness: 'live', last, time };
}

/** A `QuotesService` whose prices a test sets, and which says what is leased. */
export class FakeQuotes implements QuotesService {
  /** The markets each `request` asked for, in order. */
  readonly requested: MarketRef[][] = [];
  readonly #quotes = new Map<string, Quote>();
  readonly #leases = new Map<number, readonly MarketRef[]>();
  #next = 0;

  /** The quote `current` and `request` answer for its market from now on. */
  set(quote: Quote): void {
    this.#quotes.set(marketKey(quote.market), quote);
  }

  lease(markets: readonly MarketRef[]): Lease {
    this.#next += 1;
    const id = this.#next;
    this.#leases.set(id, [...markets]);
    return { release: () => this.#leases.delete(id) };
  }

  current(markets: readonly MarketRef[]): Quote[] {
    return markets.map((market) => this.#quotes.get(marketKey(market)) ?? unavailableQuote(market));
  }

  async request(markets: readonly MarketRef[]): Promise<Quote[]> {
    this.requested.push([...markets]);
    return this.current(markets);
  }

  /** Every market a lease holds, by `marketKey`, sorted. */
  leased(): string[] {
    const keys = new Set<string>();
    for (const markets of this.#leases.values()) {
      for (const market of markets) keys.add(marketKey(market));
    }
    return [...keys].sort();
  }
}

/** A `CandleService` serving the candles a test gives it, and counting the requests. */
export class FakeCandles implements CandleService {
  /** The series asked for, as `source:symbol:timeframe`, in order. */
  readonly asked: string[] = [];
  readonly #series = new Map<string, Candle[]>();

  /** The candles `market` has at `timeframe`, oldest first. */
  set(market: MarketRef, timeframe: Timeframe, candles: readonly Candle[]): void {
    this.#series.set(`${market.source}:${market.symbol}:${timeframe}`, [...candles]);
  }

  async candles(query: CandlesQuery): Promise<ProviderResult<CandlesPage>> {
    const key = `${query.source}:${query.symbol}:${query.timeframe}`;
    this.asked.push(key);
    const held = this.#series.get(key) ?? [];
    const { from, to } = query;
    const ranged =
      from === undefined || to === undefined
        ? held
        : held.filter((candle) => candle.openTime >= from && candle.openTime < to);
    const candles = ranged.slice(-(query.limit ?? ranged.length));
    return { ok: true, value: { candles, historyExhausted: true } };
  }
}

/** A daily candle opening at `openTime` that closes at `close`. */
export function dailyCandle(openTime: EpochMs, close: number): Candle {
  return {
    openTime,
    closeTime: openTime + 86_400_000 - 1,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1,
  };
}
