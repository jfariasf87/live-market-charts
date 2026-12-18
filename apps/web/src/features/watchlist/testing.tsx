// Test support for the watchlists: the chart page's fake server with the watchlist routes on top,
// held in memory and changed with `@md/core/watchlist` as the real server does (revisions, the
// refusals and their codes), and `POST /market/quotes` answered from quotes a test sets; the app
// with the chart page and the Watchlist tab over it; rows found by their market; quotes as the
// socket sends them; and pressing, dragging and opening menus as a person does. Only tests import
// it.
import type { ChartOptions } from '@md/chart/api';
import { testEngine } from '@md/chart/testing';
import { marketKey } from '@md/core/market/instrument';
import {
  addMarketBefore,
  addSection,
  checkWatchlistCountLimit,
  createWatchlist,
  createWatchlistMarket,
  deleteSection,
  duplicateWatchlist,
  moveEntries,
  removeMarketEntry,
  renameSection,
  setSectionCollapsed,
  touchWatchlist,
  validateWatchlistName,
  type WatchlistError,
} from '@md/core/watchlist';
import type { MarketRef } from '@md/protocol/base';
import { ERROR_STATUS, type ErrorCode, type Problem } from '@md/protocol/errors';
import { type Quote, QuotesRequest } from '@md/protocol/market';
import {
  type Watchlist,
  WatchlistCreate,
  WatchlistDuplicate,
  WatchlistEntryAdd,
  WatchlistEntryUpdate,
  WatchlistReorder,
  WatchlistUpdate,
} from '@md/protocol/watchlist';
import { act } from 'react';
import type { Feature } from '../../app/feature.ts';
import { FakeTimers, FakeWebSocket, problemOf, renderApp, settle } from '../../app/testing.tsx';
import { chartFeature } from '../chart/feature.tsx';
import { ChartServer } from '../chart/testing.tsx';
import { feature as watchlistFeature } from './feature.tsx';
import { NOTHING_REMEMBERED, useWatchlistUi, WATCHLIST_STORAGE_KEY } from './store.ts';

function json(status: number, body: unknown, type = 'application/json'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
}

/** A refusal of `@md/core/watchlist` as the server answers it (`problemFromWatchlistError`). */
function codeOf(error: WatchlistError): ErrorCode {
  switch (error.kind) {
    case 'duplicate':
      return 'watchlist_duplicate_market';
    case 'list_full':
      return 'watchlist_full';
    case 'too_many_lists':
      return 'too_many_watchlists';
    case 'not_found':
      return 'not_found';
    case 'persistence_unavailable':
    case 'save_failed':
      return 'storage_unavailable';
    default:
      return 'invalid_request';
  }
}

class Refusal extends Error {
  readonly code: ErrorCode;
  readonly extra: Partial<Problem>;
  constructor(code: ErrorCode, extra: Partial<Problem> = {}) {
    super(code);
    this.code = code;
    this.extra = extra;
  }
}

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: WatchlistError }): T {
  if (!result.ok) throw new Refusal(codeOf(result.error));
  return result.value;
}

/** A write the server took: its method, its path and its body or query. */
export interface Write {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly query: Readonly<Record<string, string>>;
}

/** The chart page's fake server with watchlists and quotes. */
export class WatchlistServer extends ChartServer {
  lists: Watchlist[];
  /** Quotes `POST /market/quotes` answers with, by `marketKey`; the rest are `unavailable`. */
  readonly restQuotes = new Map<string, Quote>();
  /** Every request to the quotes route, by the markets it named. */
  readonly quoteRequests: MarketRef[][] = [];
  readonly writes: Write[] = [];
  /** The next writes answer these problems instead, in order. */
  readonly refusals: { code: ErrorCode; extra?: Partial<Problem> }[] = [];
  /** `GET /api/watchlists` answers this problem while set. */
  listFailure: ErrorCode | null = null;
  /** Every watchlist request waits for `release()` while set. */
  holding = false;
  /** Quote requests wait for `release()` while set. */
  holdingQuotes = false;
  readonly #held: (() => void)[] = [];
  #next = 0;
  #now = 1_700_000_000_000;
  readonly #chart: typeof fetch = (this as ChartServer).fetch;

  constructor(lists?: readonly Watchlist[]) {
    super();
    this.lists = lists === undefined ? [favorites()] : [...lists];
  }

  readonly id = (): string => {
    this.#next += 1;
    return `e${this.#next}`;
  };

  /** The list called `name`, as the server holds it now. */
  list(name: string): Watchlist {
    const found = this.lists.find((list) => list.name === name);
    if (found === undefined) throw new Error(`No list is called ${name}.`);
    return found;
  }

  /** The markets of the list called `name`, in stored order, as `SLUG:SYMBOL`. */
  symbols(name: string): string[] {
    return this.list(name).entries.map((entry) =>
      entry.kind === 'market' ? marketKey(entry.market) : `###${entry.title}`,
    );
  }

  /** Lets the held writes through. */
  release(): void {
    this.holding = false;
    this.holdingQuotes = false;
    for (const go of this.#held.splice(0)) go();
  }

  override readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const path = url.pathname;
    if (!path.startsWith('/api/watchlists') && path !== '/api/market/quotes') {
      return this.#chart(input, init);
    }
    this.calls.push(`${method} ${path}`);
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    try {
      if (path === '/api/market/quotes') {
        if (this.holdingQuotes) await new Promise<void>((resolve) => this.#held.push(resolve));
        return json(200, this.#quotes(body));
      }
      const query = Object.fromEntries(url.searchParams);
      const reading = method === 'GET' && path === '/api/watchlists';
      if (!reading) this.writes.push({ method, path, body, query });
      if (this.holding) await new Promise<void>((resolve) => this.#held.push(resolve));
      if (reading) {
        if (this.listFailure !== null) throw new Refusal(this.listFailure);
        return json(200, { watchlists: this.lists });
      }
      const refusal = this.refusals.shift();
      if (refusal !== undefined) throw new Refusal(refusal.code, refusal.extra);
      const answer = this.#write(method, path.split('/').slice(3), body, query);
      return answer === null ? new Response(null, { status: 204 }) : json(200, answer);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      const problem = problemOf(error.code, error.extra);
      return json(ERROR_STATUS[error.code], problem, 'application/problem+json');
    }
  };

  #quotes(body: unknown) {
    const { markets } = QuotesRequest.parse(body);
    this.quoteRequests.push(markets);
    return {
      quotes: markets.map(
        (market): Quote =>
          this.restQuotes.get(marketKey(market)) ?? { market, freshness: 'unavailable' },
      ),
    };
  }

  /** The list `id` at `revision`, or the refusal the server answers. */
  #at(id: string | undefined, revision: number): Watchlist {
    const list = this.lists.find((each) => each.id === id);
    if (list === undefined) throw new Refusal('not_found');
    if (list.revision !== revision) {
      throw new Refusal('revision_conflict', { revision: list.revision });
    }
    return list;
  }

  /** Stores `list` as the next revision, and answers it. */
  #save(list: Watchlist, touched = true): Watchlist {
    this.#now += 1_000;
    const saved = {
      ...(touched ? touchWatchlist(list, this.#now) : list),
      revision: list.revision + 1,
    };
    this.lists = this.lists.map((each) => (each.id === saved.id ? saved : each));
    return saved;
  }

  #write(
    method: string,
    [id, action, entryId]: string[],
    body: unknown,
    query: Readonly<Record<string, string>>,
  ): Watchlist | null {
    if (method === 'POST' && id === undefined) {
      const { name } = WatchlistCreate.parse(body);
      unwrap(checkWatchlistCountLimit(this.lists));
      const list = createWatchlist(`w${this.id()}`, unwrap(validateWatchlistName(name)), this.#now);
      this.lists = [...this.lists, list];
      return list;
    }
    if (method === 'PATCH' && action === undefined) {
      const change = WatchlistUpdate.parse(body);
      let list = this.#at(id, change.revision);
      if (change.name !== undefined)
        list = { ...list, name: unwrap(validateWatchlistName(change.name)) };
      if (change.display !== undefined) list = { ...list, display: change.display };
      return this.#save(list, change.name !== undefined);
    }
    if (method === 'DELETE' && action === undefined) {
      const list = this.#at(id, Number(query.revision));
      if (list.isFavorites) throw new Refusal('favorites_not_deletable');
      this.lists = this.lists.filter((each) => each.id !== id);
      return null;
    }
    if (method === 'POST' && action === 'duplicate') {
      const { name } = WatchlistDuplicate.parse(body);
      const list = this.lists.find((each) => each.id === id);
      if (list === undefined) throw new Refusal('not_found');
      unwrap(checkWatchlistCountLimit(this.lists));
      const copy = { ...duplicateWatchlist(list, name, this.id, this.#now), id: `w${this.id()}` };
      this.lists = [...this.lists, copy];
      return copy;
    }
    if (method === 'POST' && action === 'entries') {
      const add = WatchlistEntryAdd.parse(body);
      const list = this.#at(id, add.revision);
      if (add.entry.kind === 'section') {
        return this.#save(unwrap(addSection(list, add.entry.title, this.id, add.before)).watchlist);
      }
      const { market, name, label, imageUrl, note } = add.entry;
      const row = createWatchlistMarket(this.id(), market, name, label, { imageUrl, note });
      return this.#save(unwrap(addMarketBefore(list, row, add.before)));
    }
    if (method === 'PATCH' && action === 'entries') {
      const { revision, change } = WatchlistEntryUpdate.parse(body);
      let list = this.#at(id, revision);
      if (change.kind !== 'section' || entryId === undefined) throw new Refusal('invalid_request');
      if (change.title !== undefined) list = unwrap(renameSection(list, entryId, change.title));
      if (change.collapsed !== undefined) {
        list = unwrap(setSectionCollapsed(list, entryId, change.collapsed));
      }
      return this.#save(list, change.title !== undefined);
    }
    if (method === 'DELETE' && action === 'entries' && entryId !== undefined) {
      const list = this.#at(id, Number(query.revision));
      const entry = list.entries.find((each) => each.id === entryId);
      if (entry === undefined) throw new Refusal('not_found');
      return this.#save(
        unwrap(
          entry.kind === 'market' ? removeMarketEntry(list, entryId) : deleteSection(list, entryId),
        ),
      );
    }
    if (method === 'POST' && action === 'reorder') {
      const move = WatchlistReorder.parse(body);
      const list = this.#at(id, move.revision);
      return this.#save(unwrap(moveEntries(list, move.entryIds, move.before)));
    }
    throw new Refusal('not_found');
  }
}

// MARK: Lists

let made = 0;

/** A fresh id for a list or a row made by a test. */
function testId(prefix: string): string {
  made += 1;
  return `${prefix}${made}`;
}

/** The Favorites list, with `markets` (Binance symbols, or `###Title` for a section). */
export function favorites(...markets: string[]): Watchlist {
  return listOf('Favorites', markets, true);
}

/** A list called `name` holding `markets`: Binance symbols, `SOURCE:SYMBOL`, or `###Title`. */
export function listOf(name: string, markets: readonly string[], isFavorites = false): Watchlist {
  const entries = markets.map((text) => {
    if (text.startsWith('###')) {
      const collapsed = text.endsWith('-');
      const title = collapsed ? text.slice(3, -1) : text.slice(3);
      return { kind: 'section' as const, id: testId('s'), title, collapsed };
    }
    const [source, symbol] = text.includes(':') ? text.split(':') : ['binance', text];
    return createWatchlistMarket(
      testId('m'),
      { source: source as MarketRef['source'], symbol: symbol ?? text },
      symbol ?? text,
      (symbol ?? text).toUpperCase(),
    );
  });
  return { ...createWatchlist(testId('w'), name, 1_000, { isFavorites }), entries };
}

// MARK: The app

/** Lets the app run until `done` holds: a page's code arrives by a dynamic import. */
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

/** Forgets what the watchlists remembered, as a fresh browser. */
export function forgetWatchlists(): void {
  globalThis.localStorage?.removeItem(WATCHLIST_STORAGE_KEY);
  useWatchlistUi.setState(NOTHING_REMEMBERED);
}

/**
 * The app at `path` with the chart page (its engine painting nowhere) and the Watchlist tab, over a
 * signed-in `server`, its socket open. It waits until `ready` holds (default: a list is shown).
 */
export async function renderWatchlists(
  path: string,
  server: WatchlistServer,
  ready: () => boolean = () => document.querySelector('[aria-label^="Watchlist: "]') !== null,
  extra: readonly Feature[] = [],
) {
  const timers = new FakeTimers();
  const seams = {
    createChart: (_host: HTMLElement, options: ChartOptions) =>
      testEngine({ palette: options.palette }),
    now: () => 1_700_000_000_000,
  };
  const app = renderApp({
    server,
    path,
    features: [chartFeature(seams), watchlistFeature, ...extra],
    timers,
  });
  await until(() => FakeWebSocket.made.length > 0);
  const socket = FakeWebSocket.last();
  await act(async () => socket.open());
  await until(ready);
  return { ...app, server, socket, timers };
}

// MARK: Finding and acting

/** The row of `market` (`SLUG:SYMBOL`, or a Binance symbol). */
export function row(market: string): HTMLElement {
  const qualified = market.includes(':') ? market : `BINANCE:${market}`;
  const found = [...document.querySelectorAll<HTMLButtonElement>('[data-row-main]')].filter(
    (button) => button.getAttribute('aria-label')?.endsWith(` ${qualified}`),
  );
  if (found.length !== 1) throw new Error(`${found.length} rows are ${qualified}.`);
  return found[0] as HTMLElement;
}

/** The markets of the rows drawn, in order, as their names read. */
export function rowNames(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[data-row-main]')].map(
    (button) => button.querySelector('.font-semibold')?.textContent ?? '',
  );
}

/** The list of rows. */
export function rowList(): HTMLElement {
  const list = document.querySelector<HTMLElement>('ul[aria-label$=" symbols"]');
  if (list === null) throw new Error('No rows are drawn.');
  return list;
}

/** The row the keyboard acts on, by its market's name, or `null`. */
export function selectedName(): string | null {
  const lit = document.querySelector('[data-selected] [data-row-main] .font-semibold');
  return lit?.textContent ?? null;
}

/**
 * Presses a key on the list of rows, as the keyboard does there; with no rows drawn, on the panel,
 * where nothing hears it.
 */
export async function press(key: string, init: KeyboardEventInit = {}): Promise<void> {
  const target =
    document.querySelector<HTMLElement>('ul[aria-label$=" symbols"]') ??
    document.querySelector<HTMLElement>('section[aria-label="Watchlist"]');
  if (target === null) throw new Error('No panel is drawn.');
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle();
}

/** Opens the pull-down `trigger` opens, as a press of the primary button does. */
export async function openMenu(trigger: HTMLElement): Promise<void> {
  await act(async () => {
    trigger.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }),
    );
  });
  await settle();
}

/** A row of the open menus, by its label. */
export function menuRow(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].filter((each) =>
    (each.textContent ?? '').replace(/\s+/g, ' ').trim().startsWith(label),
  );
  const exact = found.filter(
    (each) => (each.textContent ?? '').replace(/\s+/g, ' ').trim() === label,
  );
  const pick = exact.length === 1 ? exact : found;
  if (pick.length !== 1) throw new Error(`${pick.length} menu rows read ${label}.`);
  return pick[0] as HTMLElement;
}

/** Gives every drawn row a place on screen, 40 px each from the top, as a browser lays them out. */
export function layOutRows(height = 40): void {
  const list = rowList();
  list.getBoundingClientRect = () => new DOMRect(0, 0, 300, 1_000);
  [...list.querySelectorAll<HTMLElement>('[data-watchlist-row]')].forEach((element, index) => {
    element.getBoundingClientRect = () => new DOMRect(0, index * height, 300, height);
  });
}

/**
 * A pointer press, moves to each `y`, and a release, as a mouse or a finger does; then, for a
 * mouse, the click a browser sends when the release is over the row pressed.
 */
export async function dragTo(
  from: HTMLElement,
  ys: readonly number[],
  pointerType: 'mouse' | 'touch' = 'mouse',
): Promise<void> {
  const fire = (target: EventTarget, type: string, y: number) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 10,
        clientY: y,
        pointerType,
      }),
    );
  await act(async () => {
    fire(from, 'pointerdown', from.getBoundingClientRect().top + 5);
  });
  for (const y of ys) {
    await act(async () => {
      fire(globalThis, 'pointermove', y);
    });
  }
  await act(async () => {
    fire(globalThis, 'pointerup', ys.at(-1) ?? 0);
    // A mouse released over the row it pressed gets a click; a finger that moved does not.
    if (pointerType === 'mouse') {
      from.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    }
  });
  await settle();
}

/** The quote subscriptions the socket holds now, by id, with their markets as keys. */
export function quoteSubscriptions(socket: FakeWebSocket): Map<string, string[]> {
  const held = new Map<string, string[]>();
  for (const message of socket.sent as { type: string; id?: string; markets?: MarketRef[] }[]) {
    if (message.type === 'subscribe_quotes' && message.id !== undefined) {
      held.set(message.id, (message.markets ?? []).map(marketKey));
    }
    if (message.type === 'unsubscribe' && message.id !== undefined) held.delete(message.id);
  }
  return held;
}

/** The markets the socket's quote subscriptions follow now, as keys. */
export function followed(socket: FakeWebSocket): string[] {
  return [...quoteSubscriptions(socket).values()].flat().sort();
}

/** A live quote of a Binance market: `last`, moved by `percent` over the last day. */
export function quoteOf(symbol: string, last: number, percent: number): Quote {
  const reference = last / (1 + percent / 100);
  return {
    market: { source: 'binance', symbol },
    freshness: 'live',
    last,
    change: last - reference,
    changePercent: percent,
    reference: { kind: 'rolling_24h', price: reference },
    time: 1_700_000_000_000,
  };
}

/** The server sends `quotes` on the only quote subscription. */
export async function sendQuotes(socket: FakeWebSocket, quotes: readonly Quote[]): Promise<void> {
  const ids = [...quoteSubscriptions(socket).keys()];
  if (ids.length !== 1) throw new Error(`${ids.length} quote subscriptions are open.`);
  await act(async () => socket.receive({ type: 'quotes', id: ids[0], quotes }));
  await settle();
}
