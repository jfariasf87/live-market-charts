import type { MarketRef } from '@md/protocol/base';
import type {
  BarEvent,
  Lease,
  MarketBus,
  MarketEvent,
  QuoteEvent,
  Series,
  SeriesResetEvent,
} from '../market.ts';
import { copy, marketKey } from './shared.ts';

type Subscription =
  | {
      readonly kind: 'bars';
      readonly series: Series;
      readonly listener: (event: BarEvent | SeriesResetEvent) => void;
    }
  | {
      readonly kind: 'quotes';
      readonly markets: readonly MarketRef[];
      readonly listener: (event: QuoteEvent) => void;
    };

function sameSeries(a: Series, b: Series): boolean {
  return marketKey(a.market) === marketKey(b.market) && a.timeframe === b.timeframe;
}

/**
 * A `MarketBus` a test drives: `publish` hands an event to every lease it concerns, and
 * `barDemand`/`quoteDemand` say what the leases ask to stream, as the stream manager would see.
 */
export class MemoryMarketBus implements MarketBus {
  readonly #subscriptions = new Set<Subscription>();

  bars(series: Series, listener: (event: BarEvent | SeriesResetEvent) => void): Lease {
    return this.#subscribe({ kind: 'bars', series: copy(series), listener });
  }

  quotes(markets: readonly MarketRef[], listener: (event: QuoteEvent) => void): Lease {
    return this.#subscribe({ kind: 'quotes', markets: copy([...markets]), listener });
  }

  /** Hands `event` to the listeners of its series or market, in the order they subscribed. */
  publish(event: MarketEvent): void {
    for (const subscription of [...this.#subscriptions]) {
      if (!this.#subscriptions.has(subscription)) continue;
      if (subscription.kind === 'bars' && event.type !== 'quote') {
        if (sameSeries(subscription.series, event)) subscription.listener(copy(event));
      } else if (subscription.kind === 'quotes' && event.type === 'quote') {
        const key = marketKey(event.quote.market);
        if (subscription.markets.some((market) => marketKey(market) === key)) {
          subscription.listener(copy(event));
        }
      }
    }
  }

  /** Every series a lease holds, once each, in the order first leased. */
  barDemand(): Series[] {
    const demand: Series[] = [];
    for (const subscription of this.#subscriptions) {
      if (subscription.kind === 'bars' && !demand.some((s) => sameSeries(s, subscription.series))) {
        demand.push(copy(subscription.series));
      }
    }
    return demand;
  }

  /** Every market a quote lease holds, once each, in the order first leased. */
  quoteDemand(): MarketRef[] {
    const demand = new Map<string, MarketRef>();
    for (const subscription of this.#subscriptions) {
      if (subscription.kind !== 'quotes') continue;
      for (const market of subscription.markets) {
        if (!demand.has(marketKey(market))) demand.set(marketKey(market), copy(market));
      }
    }
    return [...demand.values()];
  }

  #subscribe(subscription: Subscription): Lease {
    this.#subscriptions.add(subscription);
    return { release: () => this.#subscriptions.delete(subscription) };
  }
}
