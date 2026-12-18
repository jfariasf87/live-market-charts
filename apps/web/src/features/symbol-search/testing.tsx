// Ported from DegenView src/ui/chart/symbol_picker/tests.rs (`pair`, `stub_search`, `Rig`)
// (GPL-3.0-only).
// Test support for the symbol picker: the chart page's fake server with the search and watchlist
// routes on top. A search is answered at once from DegenView's canned provider answers, ranked by
// `@md/core`'s `mergeRanked` in the server's provider order as the real server ranks them, or
// held for the test to answer. The app around it is the real one, with the real chart page (its
// engine painting nowhere). Only tests import it.
import { testEngine } from '@md/chart/testing';
import { mergeRanked, searchResultAssetClass } from '@md/core/market/search';
import { SOURCE_IDS, type SourceId } from '@md/protocol/base';
import type { ErrorCode } from '@md/protocol/errors';
import type {
  MarketKind,
  ProviderFailure,
  ProviderStatus,
  SearchResponse,
  SearchResult,
} from '@md/protocol/market';
import type { Watchlist, WatchlistEntry } from '@md/protocol/watchlist';
import { WATCHLIST_DISPLAY_DEFAULTS } from '@md/protocol/watchlist';
import { act } from 'react';
import {
  FakeTimers,
  FakeWebSocket,
  problemOf,
  renderApp,
  settle,
  type,
} from '../../app/testing.tsx';
import { chartFeature } from '../chart/feature.tsx';
import { ChartServer } from '../chart/testing.tsx';
import { symbolSearchFeature } from './feature.tsx';
import { PICKER_SOURCES } from './scope.ts';
import { DEBOUNCE_MS } from './search.ts';

const KINDS: Partial<Record<SourceId, MarketKind>> = {
  binance_futures: 'perp',
  bybit_perp: 'perp',
  hyperliquid: 'perp',
  dex_screener: 'dex_pool',
  coin_gecko: 'aggregate',
  frankfurter: 'reference',
  alpaca: 'stock',
  polymarket: 'prediction',
  kalshi: 'prediction',
};

/** A hit as a provider lists it, with its pair (`pair`). */
export function pair(source: SourceId, symbol: string, base: string, quote: string): SearchResult {
  return { ...hit(source, symbol, symbol), base, quote };
}

/** A hit named `symbol`, fetched as `id` (`SearchResult::new`). */
export function hit(source: SourceId, symbol: string, id: string): SearchResult {
  return { market: { source, symbol: id }, symbol, kind: KINDS[source] ?? 'spot' };
}

/** What a source answers a query with: its hits, or its failure's message. */
type Answer = readonly SearchResult[] | { readonly failure: string };

/** What each source lists for a few queries (`stub_search`, without the shares and prediction markets). */
export const STUB_ANSWERS: Readonly<Partial<Record<SourceId, Readonly<Record<string, Answer>>>>> = {
  binance: {
    btc: [
      pair('binance', 'BTCTRY', 'BTC', 'TRY'),
      pair('binance', 'BTCFDUSD', 'BTC', 'FDUSD'),
      pair('binance', 'BTCUSDC', 'BTC', 'USDC'),
      pair('binance', 'BTCUSDT', 'BTC', 'USDT'),
      pair('binance', 'ETHBTC', 'ETH', 'BTC'),
    ],
    btcusdt: [pair('binance', 'BTCUSDT', 'BTC', 'USDT')],
    eth: [pair('binance', 'ETHUSDT', 'ETH', 'USDT'), pair('binance', 'ETHBTC', 'ETH', 'BTC')],
    ethusdt: [pair('binance', 'ETHUSDT', 'ETH', 'USDT')],
  },
  coinbase: {
    btc: [
      pair('coinbase', 'BTC-EUR', 'BTC', 'EUR'),
      pair('coinbase', 'BTC-USDT', 'BTC', 'USDT'),
      pair('coinbase', 'BTC-USD', 'BTC', 'USD'),
    ],
    eth: [pair('coinbase', 'ETH-USD', 'ETH', 'USD')],
  },
  kraken: { boom: { failure: 'Kraken is down' } },
  dex_screener: {
    btc: [
      pair('dex_screener', 'WBTC/WETH', 'WBTC', 'WETH'),
      pair('dex_screener', 'BTC/USDC', 'BTC', 'USDC'),
    ],
  },
  coin_gecko: { btc: [hit('coin_gecko', 'BTC', 'bitcoin')] },
};

/** What an empty box is offered: the largest crypto dollar pairs on Binance (`popular`). */
export const POPULAR: readonly SearchResult[] = [
  'BTC',
  'ETH',
  'SOL',
  'BNB',
  'XRP',
  'ADA',
  'DOGE',
  'AVAX',
  'DOT',
  'LINK',
].map((base) => pair('binance', `${base}USDT`, base, 'USDT'));

/** The server's answer to `query` from `answers`: ranked across the sources asked, failures apart. */
export function answerFor(
  answers: typeof STUB_ANSWERS,
  query: Readonly<Record<string, string>>,
): SearchResponse {
  const q = query.q ?? '';
  const asked: readonly SourceId[] = PICKER_SOURCES.filter(
    (source) => query.source === undefined || query.source === source,
  );
  if (q === '') {
    return { results: POPULAR.filter((each) => asked.includes(each.market.source)), failures: [] };
  }
  const groups: (readonly SearchResult[])[] = [];
  const failures: ProviderFailure[] = [];
  for (const source of asked) {
    const answer = answers[source]?.[q];
    if (answer !== undefined && 'failure' in answer) {
      failures.push({ source, kind: 'other', message: answer.failure });
    } else {
      groups.push(answer ?? []);
    }
  }
  const scope = query.scope;
  const country = query.country?.toUpperCase();
  const kind = query.kind;
  const merged = mergeRanked(groups, q).filter((item) => {
    if (scope !== undefined && scope !== 'all') {
      const cls = searchResultAssetClass(item);
      const map: Record<string, string> = {
        crypto: 'crypto',
        stocks: 'stock',
        etfs: 'etf',
        indices: 'index',
        commodities: 'commodity',
        forex: 'forex',
        predictions: 'prediction',
      };
      if (map[scope] !== undefined && cls !== map[scope]) return false;
    }
    if (kind === 'perp' && item.kind !== 'perp') return false;
    if (kind === 'spot' && item.kind === 'perp') return false;
    if (country !== undefined && (item.country ?? '').toUpperCase() !== country) return false;
    return true;
  });
  return { results: merged, failures };
}

/** A search the picker made, which a held server answers when the test says. */
export interface SearchCall {
  /** The query as sent. */
  readonly query: Readonly<Record<string, string>>;
  /** The picker gave up on it. */
  readonly aborted: () => boolean;
  answer(response?: SearchResponse): void;
  fail(code: ErrorCode, detail?: string): void;
}

function json(status: number, body: unknown, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': contentType },
  });
}

/** A watchlist of `markets`, as the server lists one. */
export function watchlist(
  name: string,
  markets: readonly { readonly source: SourceId; readonly symbol: string; readonly name: string }[],
  isFavorites = false,
): Watchlist {
  const entries: WatchlistEntry[] = markets.map((market, index) => ({
    kind: 'market',
    id: `${name}-${index}`,
    market: { source: market.source, symbol: market.symbol },
    name: market.name,
  }));
  return {
    id: name.toLowerCase(),
    revision: 1,
    name,
    entries,
    display: WATCHLIST_DISPLAY_DEFAULTS,
    isFavorites,
    createdAt: 1,
    updatedAt: 1,
  };
}

/** The chart page's fake server, signed in, with the picker's routes. */
export class PickerServer extends ChartServer {
  /** Searches wait for the test to answer them, instead of answering from `answers` at once. */
  hold = false;
  answers = STUB_ANSWERS;
  readonly searches: SearchCall[] = [];
  watchlists: Watchlist[] = [];
  /** The watchlists route fails with this. */
  watchlistsFail: ErrorCode | null = null;
  providers: ProviderStatus[] = SOURCE_IDS.map((source) => ({ source, state: 'available' }));
  /** The chart server's routes, read before this class puts its own `fetch` over them. */
  readonly #chart: typeof fetch = (this as ChartServer).fetch;

  override readonly fetch: typeof fetch = (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const query = Object.fromEntries(url.searchParams);
    if (url.pathname === '/api/market/providers') {
      return Promise.resolve(json(200, { providers: this.providers }));
    }
    if (url.pathname === '/api/watchlists') {
      this.calls.push(`GET ${url.pathname}`);
      if (this.watchlistsFail !== null) {
        const problem = problemOf(this.watchlistsFail);
        return Promise.resolve(json(problem.status, problem, 'application/problem+json'));
      }
      return Promise.resolve(json(200, { watchlists: this.watchlists }));
    }
    if (url.pathname !== '/api/market/search') return this.#chart(input, init);
    this.calls.push(`GET ${url.pathname}`);
    return new Promise<Response>((resolve, reject) => {
      let aborted = false;
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('The request was cancelled.', 'AbortError'));
      });
      const call: SearchCall = {
        query,
        aborted: () => aborted,
        answer: (response = answerFor(this.answers, query)) => resolve(json(200, response)),
        fail: (code, detail) => {
          const problem = problemOf(code, detail === undefined ? {} : { detail });
          resolve(json(problem.status, problem, 'application/problem+json'));
        },
      };
      this.searches.push(call);
      if (!this.hold) call.answer();
    });
  };

  /** The searches made for the text `q` (popular markets: `''`), oldest first. */
  searchesFor(q: string): SearchCall[] {
    return this.searches.filter((call) => (call.query.q ?? '') === q);
  }
}

/** Lets the app run until `done` holds: the chart page's code arrives by a dynamic import. */
export async function until(done: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('The page never got there.');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  await settle();
}

/** The app at `path` with the picker and the chart page, over a signed-in `PickerServer`. */
export async function renderPicker(path = '/elsewhere', setup?: (server: PickerServer) => void) {
  const server = new PickerServer();
  setup?.(server);
  const timers = new FakeTimers();
  const chart = chartFeature({
    createChart: (_host, options) => testEngine({ palette: options.palette }),
    now: () => 1_700_000_000_000,
  });
  const app = renderApp({
    server,
    path,
    features: [chart, symbolSearchFeature({ timer: timers.timer, storage: () => localStorage })],
    timers,
  });
  await until(
    () => FakeWebSocket.made.length > 0 && (!path.startsWith('/chart') || marketButton() !== null),
  );
  await act(async () => FakeWebSocket.last().open());
  await settle();
  return { ...app, server, timers };
}

/** The chart toolbar's market button, when the chart page shows. */
export function marketButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('h1 > button');
}

/** The picker's search box; fails when the picker is closed. */
export function field(): HTMLInputElement {
  const box = document.querySelector<HTMLInputElement>('input[role="combobox"]');
  if (box === null) throw new Error('The picker is not open.');
  return box;
}

/** Whether the picker is open. */
export function isOpen(): boolean {
  return document.querySelector('input[role="combobox"]') !== null;
}

/** Presses `key` on `target`, as the keyboard does on what has focus. */
export async function press(
  key: string,
  init: KeyboardEventInit = {},
  target: EventTarget = document.activeElement ?? document.body,
): Promise<void> {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle();
}

/** Clicks `element` and lets what it starts run its course. */
export async function tap(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await settle();
}

/** A whole press of the primary button on `target`: down, up, then the click. */
export async function pointerClick(target: Element): Promise<void> {
  const init = { bubbles: true, cancelable: true, button: 0 };
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerdown', init));
    target.dispatchEvent(new MouseEvent('mousedown', init));
    target.dispatchEvent(new PointerEvent('pointerup', init));
    target.dispatchEvent(new MouseEvent('mouseup', init));
    target.dispatchEvent(new MouseEvent('click', init));
  });
  await settle();
}

/** Opens the picker with Ctrl+K (the test page is no Mac). */
export async function openWithShortcut(): Promise<void> {
  await press('k', { ctrlKey: true, code: 'KeyK' }, document.body);
}

/** Types `text` into the box and lets the debounce run out, as a person pausing does. */
export async function typeText(timers: FakeTimers, text: string): Promise<void> {
  await type(field(), text);
  await act(async () => timers.advance(DEBOUNCE_MS));
  await settle();
}

/** The rows of the list, as the exchanges name the markets. */
export function names(): string[] {
  return [...document.querySelectorAll('[role="option"]')].map(
    (option) => option.getAttribute('aria-label')?.split(', ')[0] ?? '',
  );
}

/** The captions over groups of rows. */
export function heads(): string[] {
  return [...document.querySelectorAll('[role="listbox"] fieldset')].map(
    (group) => group.getAttribute('aria-label') ?? '',
  );
}

/** The index of the highlighted row; -1 with none. */
export function highlighted(): number {
  return [...document.querySelectorAll('[role="option"]')].findIndex(
    (option) => option.getAttribute('aria-selected') === 'true',
  );
}

/** Row `index`. */
export function row(index: number): HTMLElement {
  const option = document.querySelectorAll<HTMLElement>('[role="option"]')[index];
  if (option === undefined) throw new Error(`There is no row ${index}.`);
  return option;
}
