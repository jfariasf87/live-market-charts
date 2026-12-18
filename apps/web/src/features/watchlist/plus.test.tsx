// The list's plus over the symbol picker's add mode, W-04's panel and W-03's picker together: the
// plus opens the picker for the current list, a market the list holds is checked, a pick adds the
// market to that list and keeps the picker open for the next, and a refused add says why there.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, click, FakeWebSocket, hasText, settle, viewport } from '../../app/testing.tsx';
import { symbolSearchFeature } from '../symbol-search/feature.tsx';
import {
  answerFor,
  isOpen,
  names,
  row as pickerRow,
  STUB_ANSWERS,
  tap as tapRow,
} from '../symbol-search/testing.tsx';
import {
  favorites,
  forgetWatchlists,
  renderWatchlists,
  rowNames,
  until,
  WatchlistServer,
} from './testing.tsx';

const CHART = '/chart?source=binance&symbol=BTCUSDT&timeframe=4h&type=candles';

/** The watchlist server, answering the picker's searches as DegenView's canned providers do. */
class PlusServer extends WatchlistServer {
  /** The watchlist and chart routes, read before this class puts its own `fetch` over them. */
  readonly #lists: typeof fetch = (this as WatchlistServer).fetch;

  override readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname !== '/api/market/search') return this.#lists(input, init);
    this.calls.push(`GET ${url.pathname}`);
    const answer = answerFor(STUB_ANSWERS, Object.fromEntries(url.searchParams));
    return new Response(JSON.stringify(answer), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  forgetWatchlists();
});
afterEach(cleanup);

/** The chart, with the panel showing Favorites holding `held`, and the picker's feature. */
async function page(...held: string[]): Promise<PlusServer> {
  const server = new PlusServer([favorites(...held)]);
  await renderWatchlists(CHART, server, undefined, [
    symbolSearchFeature({ storage: () => localStorage }),
  ]);
  return server;
}

/** The plus in the panel's header. */
function headerPlus(): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>('button[aria-label="Add Symbol"]');
  if (found === null) throw new Error('No plus in the header.');
  return found;
}

/** Presses `plus` and waits for the picker's popular markets. */
async function openWith(plus: HTMLButtonElement): Promise<void> {
  await click(plus);
  await settle();
  await until(() => isOpen() && names().includes('ETHUSDT'));
}

/** The picker's row for `symbol`. */
function pickerRowOf(symbol: string): HTMLElement {
  const index = names().indexOf(symbol);
  if (index < 0) throw new Error(`The picker lists no ${symbol}.`);
  return pickerRow(index);
}

describe("the list's plus", () => {
  it('opens the picker to add to the current list, with what the list holds checked', async () => {
    await page('BTCUSDT');
    await openWith(headerPlus());
    // The first popular market is the one Favorites holds: lit, checked and not offered again.
    expect(hasText('Already in Favorites')).toBe(true);
    expect(pickerRowOf('BTCUSDT').querySelector('.lucide-check')).not.toBeNull();
    expect(pickerRowOf('ETHUSDT').querySelector('.lucide-check')).toBeNull();
  });

  it('adds a pick to the current list, says so, and stays open for the next', async () => {
    const server = await page('BTCUSDT');
    await openWith(headerPlus());
    await tapRow(pickerRowOf('ETHUSDT'));
    await until(() => hasText('Added ETHUSDT'));
    expect(server.symbols('Favorites')).toEqual(['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT']);
    expect(isOpen()).toBe(true);
    // The list as it is now: the market just added is checked in the picker and drawn in the panel.
    await until(() => pickerRowOf('ETHUSDT').querySelector('.lucide-check') !== null);
    await until(() => rowNames().includes('ETHUSDT'));
  });

  it('says why in the picker when the server refuses the add', async () => {
    const server = await page('BTCUSDT');
    server.refusals.push({ code: 'watchlist_full' });
    await openWith(headerPlus());
    await tapRow(pickerRowOf('ETHUSDT'));
    await until(() => hasText(/A watchlist holds at most/));
    expect(hasText(/^Added/)).toBe(false);
    expect(server.symbols('Favorites')).toEqual(['BINANCE:BTCUSDT']);
    expect(pickerRowOf('ETHUSDT').querySelector('.lucide-check')).toBeNull();
  });

  it('is also the action of an empty list', async () => {
    const server = await page();
    expect(hasText('No Symbols')).toBe(true);
    const action = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (each) => each.textContent === 'Add Symbol' && each !== headerPlus(),
    );
    if (action === undefined) throw new Error('No Add Symbol action in the empty list.');
    await openWith(action);
    await tapRow(pickerRowOf('SOLUSDT'));
    await until(() => server.symbols('Favorites').includes('BINANCE:SOLUSDT'));
  });
});
