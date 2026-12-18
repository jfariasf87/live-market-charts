// The live prices of the rows a panel draws. One quote subscription on the tab's socket follows the
// markets drawn (500 to a subscription, the most one may name), changing its markets as rows are
// shown and hidden rather than starting over; when no row is drawn it ends. The socket sends only
// what changed, so a market that comes into view is also asked for once over REST, and its answer
// fills the row unless the socket was quicker. A market that leaves the view is forgotten, so it
// never shows an old price when it comes back (DegenView's `idle_grace_ms`, on this side).
import { marketKey } from '@md/core/market/instrument';
import type { MarketRef } from '@md/protocol/base';
import { MAX_QUOTE_MARKETS, type Quote } from '@md/protocol/market';
import { API_ROUTES } from '@md/protocol/rest';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useApi } from '../../app/services.tsx';
import { describeErrorCode, useMessages } from '../../i18n/index.ts';
import { useLiveSocket } from '../../ws/LiveSocketProvider.tsx';
import type { QuoteSubscription } from '../../ws/socket.ts';

/** The quotes held, by `marketKey`. */
export class QuoteBook {
  readonly #quotes = new Map<string, Quote>();
  readonly #listeners = new Set<() => void>();
  #version = 0;

  /** Changes each time a quote does. */
  get version(): number {
    return this.#version;
  }

  get(market: MarketRef): Quote | undefined {
    return this.#quotes.get(marketKey(market));
  }

  /** What the socket sent: it replaces what is held. */
  receive(quotes: readonly Quote[]): void {
    for (const quote of quotes) this.#quotes.set(marketKey(quote.market), quote);
    this.#changed();
  }

  /** What a request answered: it fills only markets still wanted that the socket has not priced. */
  seed(quotes: readonly Quote[], wanted: ReadonlySet<string>): void {
    let changed = false;
    for (const quote of quotes) {
      const key = marketKey(quote.market);
      if (wanted.has(key) && !this.#quotes.has(key)) {
        this.#quotes.set(key, quote);
        changed = true;
      }
    }
    if (changed) this.#changed();
  }

  /** Forgets every market but `keys`. */
  retain(keys: ReadonlySet<string>): void {
    let changed = false;
    for (const key of [...this.#quotes.keys()]) {
      if (!keys.has(key)) {
        this.#quotes.delete(key);
        changed = true;
      }
    }
    if (changed) this.#changed();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #changed(): void {
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }
}

/** The markets wanted, once each by key and in key order, and their keys as one text. */
interface Demand {
  readonly key: string;
  readonly markets: readonly MarketRef[];
}

/** `markets` as a `Demand`: a list re-sorted by price asks for nothing new. */
function demandOf(markets: readonly MarketRef[]): Demand {
  const byKey = new Map<string, MarketRef>();
  for (const market of markets) {
    const key = marketKey(market);
    if (!byKey.has(key)) byKey.set(key, market);
  }
  const sorted = [...byKey].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    key: sorted.map(([key]) => key).join('\n'),
    markets: sorted.map(([, market]) => market),
  };
}

/** `items` in runs of at most `size`. */
function chunks<T>(items: readonly T[], size: number): T[][] {
  const runs: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    runs.push(items.slice(start, start + size));
  }
  return runs;
}

/** What the rows read: each market's quote, and why the prices stopped, if they did. */
export interface LiveQuotes {
  readonly quote: (market: MarketRef) => Quote | undefined;
  /** Written for the person: the server ended the subscription. */
  readonly stopped: string | null;
  /** Subscribes again after `stopped`. */
  readonly resume: () => void;
}

/** What the hook keeps between renders. */
interface Held {
  /** One per run of 500 markets, with the keys it was last sent. */
  readonly subscriptions: { subscription: QuoteSubscription; sent: string }[];
  /** The markets asked for over REST since they came into view. */
  readonly asked: Set<string>;
  /** The markets drawn now. */
  wanted: ReadonlySet<string>;
  /** The subscriptions were made for this attempt; another starts them over. */
  attempt: number;
  /** Cancels the REST requests when the rows go. */
  controller: AbortController | null;
}

function closeAll(held: Held): void {
  for (const each of held.subscriptions.splice(0)) each.subscription.close();
  held.asked.clear();
}

/** The quotes of `markets`, live while they are drawn. */
export function useLiveQuotes(markets: readonly MarketRef[]): LiveQuotes {
  const m = useMessages();
  const socket = useLiveSocket();
  const api = useApi();
  const [book] = useState(() => new QuoteBook());
  const [stoppedCode, setStoppedCode] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useSyncExternalStore(
    book.subscribe,
    () => book.version,
    () => book.version,
  );
  // The demand changes only when the markets drawn do, not each time the rows re-sort.
  const [demand, setDemand] = useState(() => demandOf(markets));
  const next = demandOf(markets);
  if (next.key !== demand.key) setDemand(next);
  const state = useRef<Held>({
    subscriptions: [],
    asked: new Set(),
    wanted: new Set(),
    attempt: 0,
    controller: null,
  });

  useEffect(() => {
    const held = state.current;
    if (held.attempt !== attempt) {
      closeAll(held);
      held.attempt = attempt;
    }
    held.wanted = new Set(demand.markets.map(marketKey));
    book.retain(held.wanted);
    for (const key of [...held.asked]) if (!held.wanted.has(key)) held.asked.delete(key);

    const runs = chunks(demand.markets, MAX_QUOTE_MARKETS);
    runs.forEach((run, index) => {
      const sent = run.map(marketKey).join('\n');
      const current = held.subscriptions[index];
      if (current === undefined) {
        held.subscriptions[index] = {
          sent,
          subscription: socket.subscribeQuotes(run, {
            quotes: (quotes) => book.receive(quotes),
            error: (code) => setStoppedCode(code),
          }),
        };
      } else if (current.sent !== sent) {
        current.subscription.update(run);
        current.sent = sent;
      }
    });
    for (const extra of held.subscriptions.splice(runs.length)) extra.subscription.close();

    const fresh = demand.markets.filter((market) => !held.asked.has(marketKey(market)));
    for (const market of fresh) held.asked.add(marketKey(market));
    held.controller ??= new AbortController();
    const signal = held.controller.signal;
    for (const run of chunks(fresh, MAX_QUOTE_MARKETS)) {
      api
        .call(API_ROUTES.market.quotes, { body: { markets: run } }, { signal })
        .then(({ quotes }) => book.seed(quotes, state.current.wanted))
        // The socket still brings the price: a failed first answer only means a dash until then.
        .catch(() => undefined);
    }
  }, [demand, attempt, socket, api, book]);

  useEffect(
    () => () => {
      const held = state.current;
      closeAll(held);
      held.controller?.abort();
      held.controller = null;
    },
    [],
  );

  const resume = useCallback(() => {
    setStoppedCode(null);
    setAttempt((count) => count + 1);
  }, []);

  // A new function each render, which comes with each new quote: what reads it reads again.
  const quote = (market: MarketRef) => book.get(market);
  const stopped = stoppedCode === null ? null : describeErrorCode(stoppedCode, m);
  return { quote, stopped, resume };
}
