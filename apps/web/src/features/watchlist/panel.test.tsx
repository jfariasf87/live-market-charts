// Ported from DegenView src/ui/watchlist/sidebar/tests.rs (GPL-3.0-only): the list menu, the
// markets that ask for quotes, and the keys that act on the lit row.
// Then the panel over the shell's fake server and socket: rows with live prices, the subscription
// following what is drawn, charting a row, sorting, reordering by drag, touch and keyboard,
// removing, the lists and sections and their prompts, every refusal in plain words, the loading,
// empty and failed states, and the panel's place beside the chart.
import { createPortfolioCardRow } from '@md/core/watchlist';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  button,
  byLabel,
  cleanup,
  click,
  FakeWebSocket,
  hasText,
  settle,
  submit,
  type,
  viewport,
} from '../../app/testing.tsx';
import { useWatchlistUi, WATCHLIST_STORAGE_KEY } from './store.ts';
import {
  dragTo,
  favorites,
  followed,
  forgetWatchlists,
  layOutRows,
  listOf,
  menuRow,
  openMenu,
  press,
  quoteOf,
  quoteSubscriptions,
  renderWatchlists,
  row,
  rowNames,
  selectedName,
  sendQuotes,
  until,
  WatchlistServer,
} from './testing.tsx';

const CHART =
  '/chart?source=binance&symbol=BTCUSDT&timeframe=4h&type=heikin_ashi&scale=logarithmic';

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  forgetWatchlists();
});
afterEach(cleanup);

/** BTC and ETH at the root, then a section holding SOL (`sample_list`). */
function sample(): WatchlistServer {
  return new WatchlistServer([favorites('BTCUSDT', 'ETHUSDT', '###Alts', 'SOLUSDT')]);
}

/** Clicks `element` and lets what it started run its course. */
async function tap(element: HTMLElement): Promise<void> {
  await click(element);
  await settle();
}

/** The list's title, which opens the list menu. */
function title(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[aria-label^="Watchlist: "]');
  if (found === null) throw new Error('No list title.');
  return found;
}

/** The name of the list shown. */
function shownList(): string {
  return (title().getAttribute('aria-label') ?? '').replace('Watchlist: ', '');
}

/** Lights `market`'s row, as moving the keyboard to it does, without charting it. */
async function light(market: string): Promise<void> {
  await act(async () => row(market).focus());
  await settle();
}

/** The filter field, opened. */
async function filterWith(text: string): Promise<void> {
  if (document.querySelector('input[aria-label="Filter symbols"]') === null) {
    await tap(button('Filter this watchlist'));
  }
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Filter symbols"]');
  if (field === null) throw new Error('No filter field.');
  await type(field, text);
}

/** What the server was asked to change, as `METHOD path`. */
function writes(server: WatchlistServer): string[] {
  return server.writes.map((write) => `${write.method} ${write.path}`);
}

/** The id of the row of `symbol` in the list called `name` on the server. */
function entryId(server: WatchlistServer, name: string, symbol: string): string {
  const entry = server
    .list(name)
    .entries.find((each) =>
      each.kind === 'market' ? each.market.symbol === symbol : each.title === symbol,
    );
  if (entry === undefined) throw new Error(`${symbol} is not in ${name}.`);
  return entry.id;
}

/** Names a list or a section in the open prompt and confirms it. */
async function name(text: string): Promise<void> {
  const field = byLabel('Name');
  await type(field, text);
  await submit(field);
  await settle();
}

/** The notice under the title: its title and its message. */
function notice(): string | null {
  const shown = document.querySelector('[role="alert"]');
  return shown === null ? null : (shown.textContent ?? '').trim();
}

describe('the list menu', () => {
  it('the_list_menu_opens_from_the_title_and_a_click_picks_a_list', async () => {
    const server = new WatchlistServer([favorites(), listOf('Crypto', ['BTCUSDT'])]);
    await renderWatchlists('/watchlist', server);
    expect(shownList()).toBe('Favorites');
    await openMenu(title());
    await tap(menuRow('Crypto'));
    expect(shownList()).toBe('Crypto');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    // Remembered on this device.
    expect(JSON.parse(localStorage.getItem(WATCHLIST_STORAGE_KEY) ?? '{}').picked).toBe(
      server.list('Crypto').id,
    );
  });

  it('clicking_outside_the_list_menu_closes_it_and_changes_nothing', async () => {
    const server = new WatchlistServer([favorites(), listOf('Crypto', [])]);
    await renderWatchlists('/watchlist', server);
    await openMenu(title());
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    await settle();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(shownList()).toBe('Favorites');
  });

  it('the_list_menu_asks_for_a_name_before_creating_a_list', async () => {
    const server = new WatchlistServer([favorites(), listOf('Crypto', [])]);
    await renderWatchlists('/watchlist', server);
    await openMenu(title());
    await tap(menuRow('Create New Watchlist…'));
    expect(hasText('New Watchlist')).toBe(true);
    expect(hasText('Name the new watchlist.')).toBe(true);
    expect(server.writes).toEqual([]);
  });

  it('lists every list with its count of markets, and Favorites cannot be deleted', async () => {
    const server = new WatchlistServer([
      favorites('BTCUSDT', '###Alts', 'SOLUSDT'),
      listOf('Crypto', ['ETHUSDT']),
    ]);
    await renderWatchlists('/watchlist', server);
    await openMenu(title());
    expect(menuRow('Favorites').textContent).toBe('Favorites2');
    expect(menuRow('Crypto').textContent).toBe('Crypto1');
    expect(menuRow('Favorites').getAttribute('aria-checked')).toBe('true');
    expect(menuRow('Delete Watchlist…').hasAttribute('data-disabled')).toBe(true);
    await tap(menuRow('Crypto'));
    await openMenu(title());
    expect(menuRow('Delete Watchlist…').hasAttribute('data-disabled')).toBe(false);
  });

  it('falls back to Favorites when the list picked is gone, and remembers it', async () => {
    useWatchlistUi.setState({ picked: 'deleted-elsewhere' });
    const server = new WatchlistServer([listOf('Crypto', []), favorites('BTCUSDT')]);
    await renderWatchlists('/watchlist', server);
    expect(shownList()).toBe('Favorites');
    expect(useWatchlistUi.getState().picked).toBe(server.list('Favorites').id);
  });
});

describe('rows', () => {
  it('names each market as DegenView does, with the line under its name', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT', 'alpaca:AAPL')]);
    server.lists = server.lists.map((list) => ({
      ...list,
      entries: list.entries.map((entry) =>
        entry.kind === 'market' && entry.market.source === 'alpaca'
          ? { ...entry, name: 'Apple Inc.', label: 'AAPL' }
          : entry,
      ),
    }));
    await renderWatchlists('/watchlist', server);
    expect(rowNames()).toEqual(['BTCUSDT', 'Apple Inc.']);
    expect(row('BTCUSDT').textContent).toContain('Binance');
    expect(row('ALPACA:AAPL').textContent).toContain('AAPL · Alpaca (IEX)');
    // No quote yet: dashes, never a zero.
    expect(row('BTCUSDT').querySelector('[data-column="change_percent"]')?.textContent).toBe('–');
  });

  it('prices each row live, its change coloured by its direction', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await sendQuotes(page.socket, [
      quoteOf('BTCUSDT', 67_000, 1.5),
      quoteOf('ETHUSDT', 1_900, -2.25),
    ]);
    const last = row('BTCUSDT').querySelector('[data-column="last"]');
    expect(last?.textContent).toMatch(/^67,?000/);
    const up = row('BTCUSDT').querySelector('[data-column="change_percent"] span');
    expect(up?.textContent).toBe('+1.50%');
    expect(up?.className).toContain('text-up');
    const down = row('ETHUSDT').querySelector('[data-column="change_percent"] span');
    expect(down?.textContent).toBe('-2.25%');
    expect(down?.className).toContain('text-down');
    // With the subtitle on and no change column, the change sits under the price.
    expect(last?.querySelector('.text-caption')?.className).toContain('text-up');
  });

  it('dims an old price, and warns where a market has none for a reason', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await sendQuotes(page.socket, [
      { ...quoteOf('BTCUSDT', 67_000, 1.5), freshness: 'stale' },
      {
        market: { source: 'binance', symbol: 'ETHUSDT' },
        freshness: 'unsupported',
        note: 'Binance has no quotes for this market',
      },
    ]);
    expect(row('BTCUSDT').className).toContain('opacity-60');
    expect(row('ETHUSDT').className).not.toContain('opacity-60');
    const warning = row('ETHUSDT').querySelector('[data-column="last"] [aria-label]');
    expect(warning?.getAttribute('aria-label')).toBe('Binance has no quotes for this market');
    expect(row('ETHUSDT').title).toBe('Binance has no quotes for this market');
  });

  it('fills a row from REST at once, asking only for markets newly drawn', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT', '###Alts-', 'SOLUSDT')]);
    server.restQuotes.set('BINANCE:BTCUSDT', quoteOf('BTCUSDT', 50_000, 2));
    server.restQuotes.set('BINANCE:SOLUSDT', quoteOf('SOLUSDT', 150, -1));
    await renderWatchlists('/watchlist', server);
    await until(() => server.quoteRequests.length === 1);
    expect(row('BTCUSDT').querySelector('[data-column="change_percent"]')?.textContent).toBe(
      '+2.00%',
    );
    await tap(button('Alts section, 1 symbol'));
    await until(() => server.quoteRequests.length === 2);
    expect(server.quoteRequests.map((markets) => markets.map((each) => each.symbol))).toEqual([
      ['BTCUSDT'],
      ['SOLUSDT'],
    ]);
    expect(row('SOLUSDT').querySelector('[data-column="change_percent"]')?.textContent).toBe(
      '-1.00%',
    );
  });
});

describe('quotes follow the rows drawn', () => {
  it('keeps a socket’s price over a REST answer that comes after it', async () => {
    const server = sample();
    server.restQuotes.set('BINANCE:BTCUSDT', quoteOf('BTCUSDT', 50_000, -4));
    server.restQuotes.set('BINANCE:ETHUSDT', quoteOf('ETHUSDT', 1_800, 1));
    server.holdingQuotes = true;
    const page = await renderWatchlists('/watchlist', server);
    await sendQuotes(page.socket, [quoteOf('BTCUSDT', 67_000, 3)]);
    server.release();
    await until(() => row('ETHUSDT').textContent?.includes('+1.00%') === true);
    expect(row('BTCUSDT').querySelector('[data-column="change_percent"]')?.textContent).toBe(
      '+3.00%',
    );
  });

  it('forgets a market’s price when its row is hidden, so it never comes back old', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await sendQuotes(page.socket, [quoteOf('SOLUSDT', 150, 7)]);
    expect(row('SOLUSDT').querySelector('[data-column="change_percent"]')?.textContent).toBe(
      '+7.00%',
    );
    await tap(button('Alts section, 1 symbol'));
    await tap(button('Alts section, 1 symbol'));
    expect(row('SOLUSDT').querySelector('[data-column="change_percent"]')?.textContent).toBe('–');
  });

  it('only_drawn_market_rows_ask_for_quotes', async () => {
    const shown = favorites('BTCUSDT', 'ETHUSDT', '###Alts', 'SOLUSDT');
    const card = createPortfolioCardRow('card', { kind: 'top_performers' }, 'All');
    const server = new WatchlistServer([
      { ...shown, entries: [...shown.entries, card] },
      listOf('Library', ['LTCUSDT', 'XRPUSDT', 'DOGEUSDT']),
    ]);
    const page = await renderWatchlists('/watchlist', server);
    // The other list and the card do not ask; the open section's SOL does.
    expect(followed(page.socket)).toEqual([
      'BINANCE:BTCUSDT',
      'BINANCE:ETHUSDT',
      'BINANCE:SOLUSDT',
    ]);

    await tap(button('Alts section, 2 symbols'));
    expect(followed(page.socket)).toEqual(['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT']);

    await filterWith('eth');
    expect(followed(page.socket)).toEqual(['BINANCE:ETHUSDT']);

    await filterWith('nothing');
    expect(followed(page.socket)).toEqual([]);
  });

  it('changes one subscription’s markets in place, and ends it when the rows go', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    const [id] = [...quoteSubscriptions(page.socket).keys()];
    await tap(button('Alts section, 1 symbol'));
    expect([...quoteSubscriptions(page.socket).keys()]).toEqual([id]);
    // Re-sorting by price asks for nothing new.
    const sent = page.socket.sent.length;
    await sendQuotes(page.socket, [quoteOf('ETHUSDT', 2_000, 5)]);
    expect(page.socket.sent.length).toBe(sent);
    await act(async () => {
      await page.router.navigate('/');
    });
    await settle();
    expect(page.socket.sent).toContainEqual({ type: 'unsubscribe', id });
  });

  it('says when the prices stopped, and subscribes again on Resume Prices', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    const [id] = [...quoteSubscriptions(page.socket).keys()];
    await act(async () =>
      page.socket.receive({
        type: 'subscription_error',
        id,
        code: 'internal_error',
        message: 'Unable to start quote subscription.',
      }),
    );
    await settle();
    expect(hasText('Live prices stopped. Something went wrong')).toBe(true);
    await tap(button('Resume Prices'));
    expect(hasText(/Live prices stopped/)).toBe(false);
    const again = [...quoteSubscriptions(page.socket).keys()].filter((each) => each !== id);
    expect(again).toHaveLength(1);
    expect(followed(page.socket)).toContain('BINANCE:SOLUSDT');
  });
});

describe('the keys act on the lit row', () => {
  it('keys_never_reach_a_row_a_filter_hides', async () => {
    for (const key of ['Delete', 'Backspace', 'Enter']) {
      FakeWebSocket.reset();
      const page = await renderWatchlists('/watchlist', sample());
      await light('BTCUSDT');
      expect(selectedName()).toBe('BTCUSDT');
      await filterWith('eth');
      await press(key);
      expect(page.server.writes, `${key} acted on a hidden row`).toEqual([]);
      expect(page.router.state.location.pathname).toBe('/watchlist');
      // A row the browser does not draw shows no light: shown again, it has none.
      await filterWith('');
      expect(selectedName(), 'a hidden row stays selected').toBeNull();
      cleanup();
    }

    // The same key on a drawn row still works.
    FakeWebSocket.reset();
    const page = await renderWatchlists('/watchlist', sample());
    const eth = entryId(page.server, 'Favorites', 'ETHUSDT');
    await light('ETHUSDT');
    await filterWith('eth');
    await press('Delete');
    const list = page.server.list('Favorites');
    expect(writes(page.server)).toEqual([`DELETE /api/watchlists/${list.id}/entries/${eth}`]);
  });

  it('keys_reach_a_selected_row_that_is_drawn', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await light('BTCUSDT');
    await press('Enter');
    // The chart route loads lazily, so the navigation lands a moment after the action.
    await until(() => page.router.state.location.pathname === '/chart');
    expect(page.router.state.location.pathname).toBe('/chart');
  });

  it('keys_never_reach_a_row_inside_a_collapsed_section', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await light('SOLUSDT');
    await tap(button('Alts section, 1 symbol'));
    await press('Delete');
    expect(page.server.writes.map((write) => write.method)).toEqual(['PATCH']);
    await tap(button('Alts section, 1 symbol'));
    expect(selectedName()).toBeNull();
  });

  it('a_filter_with_no_matches_leaves_nothing_selected', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await light('BTCUSDT');
    await filterWith('nothing');
    await press('Delete');
    expect(page.server.writes).toEqual([]);
    await filterWith('');
    expect(selectedName()).toBeNull();
  });

  it('walks the market rows with the arrows, past the section headings', async () => {
    await renderWatchlists('/watchlist', sample());
    await press('ArrowDown');
    expect(selectedName()).toBe('BTCUSDT');
    await press('ArrowDown');
    await press('ArrowDown');
    expect(selectedName()).toBe('SOLUSDT');
    expect(document.activeElement).toBe(row('SOLUSDT'));
    await press('ArrowDown');
    expect(selectedName()).toBe('SOLUSDT');
    await press('ArrowUp');
    expect(selectedName()).toBe('ETHUSDT');
    await press('Home');
    expect(selectedName()).toBe('BTCUSDT');
  });
});

describe('charting a row', () => {
  it('charts the row clicked, keeping the chart’s timeframe, type and scale', async () => {
    const page = await renderWatchlists(CHART, sample());
    expect(row('BTCUSDT').getAttribute('aria-current')).toBe('true');
    expect(row('ETHUSDT').getAttribute('aria-current')).toBeNull();
    await tap(row('ETHUSDT'));
    expect(page.router.state.location.search).toBe(
      '?source=binance&symbol=ETHUSDT&timeframe=4h&type=heikin_ashi&scale=logarithmic',
    );
    expect(page.router.state.historyAction).toBe('REPLACE');
    expect(row('ETHUSDT').getAttribute('aria-current')).toBe('true');
    expect(row('BTCUSDT').getAttribute('aria-current')).toBeNull();
  });

  it('opens the chart from the Watchlist tab in the look it was last shown in', async () => {
    const page = await renderWatchlists(CHART, sample());
    await act(async () => {
      await page.router.navigate('/watchlist');
    });
    await until(() => document.querySelector('[aria-label^="Watchlist: "]') !== null);
    // The market last charted is lit here too.
    expect(row('BTCUSDT').getAttribute('aria-current')).toBe('true');
    await tap(row('SOLUSDT'));
    // The chart route loads lazily, so the navigation lands a moment after the action.
    await until(() => page.router.state.location.pathname === '/chart');
    expect(page.router.state.location.pathname).toBe('/chart');
    expect(page.router.state.location.search).toBe(
      '?source=binance&symbol=SOLUSDT&timeframe=4h&type=heikin_ashi&scale=logarithmic',
    );
    expect(page.router.state.historyAction).toBe('PUSH');
  });

  it('opens the chart in the person’s defaults when no chart was shown yet', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await tap(row('ETHUSDT'));
    expect(page.router.state.location.pathname).toBe('/chart');
    expect(new URLSearchParams(page.router.state.location.search).get('symbol')).toBe('ETHUSDT');
  });
});

describe('sorting', () => {
  it('sorts by a column’s title: largest first, then smallest, then back to Manual', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await sendQuotes(page.socket, [
      quoteOf('BTCUSDT', 67_000, -1),
      quoteOf('ETHUSDT', 1_900, 3),
      quoteOf('SOLUSDT', 150, 2),
    ]);
    await tap(button('Sort by change percent'));
    expect(page.server.list('Favorites').display.sort).toEqual({
      key: 'change_percent',
      ascending: false,
    });
    // Each section sorts on its own: SOL stays under Alts.
    expect(rowNames()).toEqual(['ETHUSDT', 'BTCUSDT', 'SOLUSDT']);
    expect(button('Sort by change percent').textContent).toBe('Chg% ▼');
    await tap(button('Sort by change percent'));
    expect(rowNames()).toEqual(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
    await tap(button('Sort by change percent'));
    expect(page.server.list('Favorites').display.sort).toEqual({ key: 'manual', ascending: true });
    // Sorting never rewrote the stored order.
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:BTCUSDT',
      'BINANCE:ETHUSDT',
      '###Alts',
      'BINANCE:SOLUSDT',
    ]);
  });

  it('sorts from the options menu, and flips it with Descending', async () => {
    const server = new WatchlistServer([favorites('ETHUSDT', 'BTCUSDT', 'ADAUSDT')]);
    await renderWatchlists('/watchlist', server);
    await openMenu(button('Watchlist options'));
    await tap(menuRow('Sort By'));
    await settle();
    await tap(menuRow('Symbol'));
    expect(server.list('Favorites').display.sort).toEqual({ key: 'symbol', ascending: true });
    expect(rowNames()).toEqual(['ADAUSDT', 'BTCUSDT', 'ETHUSDT']);
    await openMenu(button('Watchlist options'));
    await tap(menuRow('Sort By'));
    await settle();
    await tap(menuRow('Descending'));
    expect(server.list('Favorites').display.sort).toEqual({ key: 'symbol', ascending: false });
    expect(rowNames()).toEqual(['ETHUSDT', 'BTCUSDT', 'ADAUSDT']);
  });

  it('shows and hides columns and the line under the names', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await openMenu(button('Watchlist options'));
    await tap(menuRow('Columns'));
    await settle();
    await tap(menuRow('Volume'));
    expect(page.server.list('Favorites').display.columns).toEqual([
      'last',
      'change_percent',
      'volume',
    ]);
    expect(row('BTCUSDT').querySelector('[data-column="volume"]')).not.toBeNull();
    await tap(menuRow('Show Symbol Subtitle'));
    expect(page.server.list('Favorites').display.showsDescription).toBe(false);
    expect(row('BTCUSDT').textContent).not.toContain('Binance');
  });
});

describe('reordering', () => {
  it('moves a row dragged with the mouse to the boundary nearest the pointer', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    layOutRows();
    const list = page.server.list('Favorites');
    // Rows sit at 0, 40, 80 and 120: 95 is nearest the boundary before the section.
    await dragTo(row('BTCUSDT'), [30, 95]);
    expect(page.server.writes.at(-1)?.body).toEqual({
      revision: list.revision,
      entryIds: [entryId(page.server, 'Favorites', 'BTCUSDT')],
      before: entryId(page.server, 'Favorites', 'Alts'),
    });
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:ETHUSDT',
      'BINANCE:BTCUSDT',
      '###Alts',
      'BINANCE:SOLUSDT',
    ]);
    expect(rowNames()).toEqual(['ETHUSDT', 'BTCUSDT', 'SOLUSDT']);
    // The release charted nothing.
    expect(page.router.state.location.pathname).toBe('/watchlist');
  });

  it('drops past the last row at the end of the last section', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    layOutRows();
    await dragTo(row('BTCUSDT'), [300]);
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:ETHUSDT',
      '###Alts',
      'BINANCE:SOLUSDT',
      'BINANCE:BTCUSDT',
    ]);
  });

  it('shows the move at once, before the server answers', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    layOutRows();
    page.server.holding = true;
    await dragTo(row('SOLUSDT'), [10]);
    expect(rowNames()).toEqual(['SOLUSDT', 'BTCUSDT', 'ETHUSDT']);
    page.server.release();
    await settle();
    expect(page.server.symbols('Favorites')[0]).toBe('BINANCE:SOLUSDT');
    expect(rowNames()).toEqual(['SOLUSDT', 'BTCUSDT', 'ETHUSDT']);
  });

  it('draws a line where the row would land, and Escape puts it back', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    layOutRows();
    const fire = (target: EventTarget, kind: string, y: number) =>
      act(async () => {
        target.dispatchEvent(
          new PointerEvent(kind, { bubbles: true, button: 0, clientY: y, pointerType: 'mouse' }),
        );
      });
    await fire(row('BTCUSDT'), 'pointerdown', 5);
    await fire(globalThis, 'pointermove', 95);
    const line = document.querySelector<HTMLElement>('li[aria-hidden].bg-text');
    expect(line?.style.top).toBe('79px');
    await act(async () => {
      globalThis.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    await fire(globalThis, 'pointerup', 95);
    await settle();
    expect(document.querySelector('li[aria-hidden].bg-text')).toBeNull();
    expect(page.server.writes).toEqual([]);
  });

  it('a press that does not move charts the row instead', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    layOutRows();
    await dragTo(row('ETHUSDT'), [6]);
    expect(page.server.writes).toEqual([]);
    // The chart route loads lazily, so the navigation lands a moment after the action.
    await until(() => page.router.state.location.pathname === '/chart');
    expect(page.router.state.location.pathname).toBe('/chart');
  });

  it('writes one list’s moves one after another, each on the revision before', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await light('BTCUSDT');
    page.server.holding = true;
    await press('ArrowDown', { altKey: true });
    await press('ArrowDown', { altKey: true });
    expect(page.server.writes).toHaveLength(1);
    page.server.release();
    await until(() => page.server.writes.length === 2);
    await settle();
    expect(
      page.server.writes.map((write) => (write.body as { revision: number }).revision),
    ).toEqual([0, 1]);
    expect(notice()).toBeNull();
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:ETHUSDT',
      '###Alts',
      'BINANCE:BTCUSDT',
      'BINANCE:SOLUSDT',
    ]);
  });

  it('drags by touch from the grip, while a touch on the rest of the row scrolls', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    layOutRows();
    await dragTo(row('ETHUSDT'), [130], 'touch');
    expect(page.server.writes).toEqual([]);
    expect(page.router.state.location.pathname).toBe('/watchlist');
    const grip = row('ETHUSDT').querySelector<HTMLElement>('[aria-hidden].touch-none');
    if (grip === null) throw new Error('No grip.');
    await dragTo(grip, [150], 'touch');
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:BTCUSDT',
      '###Alts',
      'BINANCE:SOLUSDT',
      'BINANCE:ETHUSDT',
    ]);
  });

  it('while sorted, a dragged market only changes section', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT', 'ETHUSDT', '###Alts', 'SOLUSDT')]);
    server.lists = server.lists.map((list) => ({
      ...list,
      display: { ...list.display, sort: { key: 'symbol', ascending: true } },
    }));
    const page = await renderWatchlists('/watchlist', server);
    layOutRows();
    // Within its own section nothing moves.
    await dragTo(row('ETHUSDT'), [10]);
    expect(page.server.writes).toEqual([]);
    // Under the section's heading it joins the section, at its end.
    await dragTo(row('BTCUSDT'), [130]);
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:ETHUSDT',
      '###Alts',
      'BINANCE:SOLUSDT',
      'BINANCE:BTCUSDT',
    ]);
  });

  it('moves the lit row with ⌥↑ and ⌥↓, the light staying on it', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await light('BTCUSDT');
    await press('ArrowDown', { altKey: true });
    expect(page.server.symbols('Favorites').slice(0, 2)).toEqual([
      'BINANCE:ETHUSDT',
      'BINANCE:BTCUSDT',
    ]);
    expect(selectedName()).toBe('BTCUSDT');
    await press('ArrowDown', { altKey: true });
    // Past the heading, into the section.
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:ETHUSDT',
      '###Alts',
      'BINANCE:BTCUSDT',
      'BINANCE:SOLUSDT',
    ]);
    await press('ArrowUp', { altKey: true });
    await press('ArrowUp', { altKey: true });
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:BTCUSDT',
      'BINANCE:ETHUSDT',
      '###Alts',
      'BINANCE:SOLUSDT',
    ]);
    await press('ArrowUp', { altKey: true });
    expect(page.server.writes).toHaveLength(4);
  });
});

describe('removing a row', () => {
  it('removes a row from its menu, and with Delete', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await openMenu(button('Actions for ETHUSDT'));
    await tap(menuRow('Remove from Watchlist'));
    expect(rowNames()).toEqual(['BTCUSDT', 'SOLUSDT']);
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:BTCUSDT',
      '###Alts',
      'BINANCE:SOLUSDT',
    ]);
    await light('SOLUSDT');
    await press('Backspace');
    expect(page.server.symbols('Favorites')).toEqual(['BINANCE:BTCUSDT', '###Alts']);
    expect(hasText('Drag symbols here')).toBe(true);
  });

  it('opens the lit row’s menu from the keyboard, its button alone in the Tab order', async () => {
    await renderWatchlists('/watchlist', sample());
    await light('ETHUSDT');
    expect(button('Actions for ETHUSDT').tabIndex).toBe(0);
    expect(button('Actions for BTCUSDT').tabIndex).toBe(-1);
    expect(row('ETHUSDT').tabIndex).toBe(0);
    expect(row('BTCUSDT').tabIndex).toBe(-1);
    await press('F10');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await press('F10', { shiftKey: true });
    expect(menuRow('Remove from Watchlist')).toBeDefined();
  });

  it('keys on a row’s menu button are the menu’s, never the row’s', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await light('ETHUSDT');
    for (const key of ['Enter', 'Delete']) {
      await act(async () => {
        button('Actions for ETHUSDT').dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
        );
      });
      await settle();
    }
    expect(page.router.state.location.pathname).toBe('/watchlist');
    expect(page.server.writes).toEqual([]);
  });
});

describe('lists', () => {
  it('creates a list and shows it', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT')]);
    await renderWatchlists('/watchlist', server);
    await openMenu(title());
    await tap(menuRow('Create New Watchlist…'));
    await name('Swing  trades');
    expect(server.writes.at(-1)?.body).toEqual({ name: 'Swing trades' });
    expect(shownList()).toBe('Swing trades');
    expect(hasText('No Symbols')).toBe(true);
  });

  it('waits for a name the list would take', async () => {
    await renderWatchlists('/watchlist', new WatchlistServer([favorites()]));
    await openMenu(title());
    await tap(menuRow('Create New Watchlist…'));
    await type(byLabel('Name'), '   ');
    expect(button('Create').disabled).toBe(true);
    await type(byLabel('Name'), 'Crypto');
    expect(button('Create').disabled).toBe(false);
  });

  it('renames a list, Favorites too', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT')]);
    await renderWatchlists('/watchlist', server);
    await openMenu(title());
    await tap(menuRow('Rename Watchlist…'));
    expect(byLabel('Name').value).toBe('Favorites');
    await name('Starred');
    expect(server.lists[0]?.name).toBe('Starred');
    expect(server.lists[0]?.isFavorites).toBe(true);
    expect(shownList()).toBe('Starred');
  });

  it('makes a copy and shows it', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT', 'ETHUSDT')]);
    await renderWatchlists('/watchlist', server);
    await openMenu(title());
    await tap(menuRow('Make a Copy…'));
    expect(byLabel('Name').value).toBe('Favorites copy');
    await name('Favorites copy');
    expect(shownList()).toBe('Favorites copy');
    expect(rowNames()).toEqual(['BTCUSDT', 'ETHUSDT']);
  });

  it('deletes a list after asking, then shows Favorites', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT'), listOf('Crypto', ['ETHUSDT'])]);
    await renderWatchlists('/watchlist', server);
    await openMenu(title());
    await tap(menuRow('Crypto'));
    await openMenu(title());
    await tap(menuRow('Delete Watchlist…'));
    expect(hasText('Delete “Crypto”?')).toBe(true);
    expect(server.writes).toEqual([]);
    await tap(button('Delete'));
    await settle();
    expect(server.lists.map((list) => list.name)).toEqual(['Favorites']);
    expect(shownList()).toBe('Favorites');
  });
});

describe('sections', () => {
  it('adds a section at the end, empty until a market is dragged in', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await openMenu(button('Watchlist options'));
    await tap(menuRow('Add Section…'));
    expect(hasText('Sections group symbols under a heading.')).toBe(true);
    await name('Memes');
    expect(page.server.symbols('Favorites').at(-1)).toBe('###Memes');
    expect(button('Memes section, 0 symbols')).toBeDefined();
    expect(hasText('Drag symbols here')).toBe(true);
    layOutRows();
    // Rows: BTC, ETH, Alts, SOL, Memes, its empty place.
    await dragTo(row('BTCUSDT'), [230]);
    expect(page.server.symbols('Favorites').slice(-2)).toEqual(['###Memes', 'BINANCE:BTCUSDT']);
  });

  it('folds a section with a click on its heading', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await tap(button('Alts section, 1 symbol'));
    expect(page.server.writes.at(-1)?.body).toEqual({
      revision: 0,
      change: { kind: 'section', collapsed: true },
    });
    expect(rowNames()).toEqual(['BTCUSDT', 'ETHUSDT']);
    expect(button('Alts section, 1 symbol').getAttribute('aria-expanded')).toBe('false');
    await tap(button('Alts section, 1 symbol'));
    expect(rowNames()).toEqual(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
  });

  it('renames and deletes a section from its menu; its markets join the section above', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await openMenu(button('Actions for the Alts section'));
    await tap(menuRow('Rename Section…'));
    expect(byLabel('Name').value).toBe('Alts');
    await name('Majors');
    expect(page.server.symbols('Favorites')[2]).toBe('###Majors');
    await openMenu(button('Actions for the Majors section'));
    await tap(menuRow('Delete Section'));
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:BTCUSDT',
      'BINANCE:ETHUSDT',
      'BINANCE:SOLUSDT',
    ]);
  });

  it('moves a market to a section, or out of every section, from its menu', async () => {
    const page = await renderWatchlists('/watchlist', sample());
    await openMenu(button('Actions for BTCUSDT'));
    await tap(menuRow('Move to Section'));
    await settle();
    await tap(menuRow('Alts'));
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:ETHUSDT',
      '###Alts',
      'BINANCE:SOLUSDT',
      'BINANCE:BTCUSDT',
    ]);
    await openMenu(button('Actions for SOLUSDT'));
    await tap(menuRow('Move to Section'));
    await settle();
    await tap(menuRow('No Section'));
    expect(page.server.symbols('Favorites')).toEqual([
      'BINANCE:ETHUSDT',
      'BINANCE:SOLUSDT',
      '###Alts',
      'BINANCE:BTCUSDT',
    ]);
  });
});

describe('other lists', () => {
  it('adds a market to another list and takes it out, the menu staying open', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT'), listOf('Crypto', [])]);
    await renderWatchlists('/watchlist', server);
    await openMenu(button('Actions for BTCUSDT'));
    await tap(menuRow('Add to Watchlist'));
    await settle();
    await tap(menuRow('Crypto'));
    expect(server.symbols('Crypto')).toEqual(['BINANCE:BTCUSDT']);
    expect(menuRow('Crypto').getAttribute('aria-checked')).toBe('true');
    await tap(menuRow('Crypto'));
    expect(server.symbols('Crypto')).toEqual([]);
  });

  it('makes a new list that starts with the market', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT')]);
    await renderWatchlists('/watchlist', server);
    await openMenu(button('Actions for BTCUSDT'));
    await tap(menuRow('Add to Watchlist'));
    await settle();
    await tap(menuRow('New Watchlist…'));
    expect(hasText('Name the new watchlist. BTCUSDT will be added to it.')).toBe(true);
    await name('Swing');
    await settle();
    expect(server.symbols('Swing')).toEqual(['BINANCE:BTCUSDT']);
    expect(shownList()).toBe('Favorites');
  });
});

describe('refusals in plain words', () => {
  it('says a market is already in the list', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT'), listOf('Crypto', [])]);
    await renderWatchlists('/watchlist', server);
    server.refusals.push({ code: 'watchlist_duplicate_market' });
    await openMenu(button('Actions for BTCUSDT'));
    await tap(menuRow('Add to Watchlist'));
    await settle();
    await tap(menuRow('Crypto'));
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(notice()).toBe('Already in Watchlist“BTCUSDT” is already in this watchlist.');
  });

  it('says a list is full, and that there are too many lists, until dismissed', async () => {
    const server = new WatchlistServer([favorites('BTCUSDT')]);
    await renderWatchlists('/watchlist', server);
    server.refusals.push({ code: 'watchlist_full' });
    await openMenu(button('Watchlist options'));
    await tap(menuRow('Add Section…'));
    await name('Memes');
    expect(notice()).toBe('Watchlist FullA watchlist holds at most 5000 items.');
    server.refusals.push({ code: 'too_many_watchlists' });
    await openMenu(title());
    await tap(menuRow('Create New Watchlist…'));
    await name('One too many');
    expect(notice()).toBe('Too Many WatchlistsYou can have at most 200 watchlists.');
    expect(shownList()).toBe('Favorites');
    await tap(button('Dismiss'));
    expect(notice()).toBeNull();
  });

  it('reads the lists again when they changed elsewhere, and says so', async () => {
    const server = sample();
    await renderWatchlists('/watchlist', server);
    // Another window adds a market.
    const list = server.list('Favorites');
    server.lists = [
      {
        ...list,
        revision: list.revision + 1,
        entries: [...listOf('x', ['ADAUSDT']).entries, ...list.entries],
      },
    ];
    await openMenu(button('Actions for ETHUSDT'));
    await tap(menuRow('Remove from Watchlist'));
    await settle();
    expect(notice()).toBe(
      'Changed ElsewhereThis watchlist was changed in another window. It now shows the latest version.',
    );
    expect(rowNames()).toEqual(['ADAUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
  });
});

describe('states', () => {
  it('shows the candles while the lists load', async () => {
    const server = sample();
    server.holding = true;
    await renderWatchlists(
      '/watchlist',
      server,
      () => document.querySelector('[aria-label="Loading the watchlists"]') !== null,
    );
    server.release();
    await until(() => rowNames().length === 3);
    expect(document.querySelector('[aria-label="Loading the watchlists"]')).toBeNull();
  });

  it('says the lists did not load, and reads them again', async () => {
    const server = sample();
    server.listFailure = 'internal_error';
    await renderWatchlists('/watchlist', server, () => hasText('Watchlists didn’t load'));
    server.listFailure = null;
    await tap(button('Reload Watchlists'));
    await until(() => rowNames().length === 3);
  });

  it('says the saved lists cannot be read', async () => {
    const server = sample();
    server.listFailure = 'storage_unavailable';
    await renderWatchlists('/watchlist', server, () => hasText('Watchlists Unavailable'));
    expect(
      hasText("Your saved watchlists couldn't be read, so changes are turned off to protect them"),
    ).toBe(true);
  });

  it('says what an empty list is for, and what a filter found nothing in', async () => {
    const server = new WatchlistServer([favorites(), listOf('Crypto', ['BTCUSDT'])]);
    await renderWatchlists('/watchlist', server);
    expect(hasText('No Symbols')).toBe(true);
    await openMenu(title());
    await tap(menuRow('Crypto'));
    await filterWith('zzz');
    expect(hasText('Nothing in Crypto matches this filter.')).toBe(true);
    await tap(button('Clear Filter'));
    expect(rowNames()).toEqual(['BTCUSDT']);
  });
});

describe('the panel beside the chart', () => {
  it('is open beside a desktop’s chart; its own button and the toolbar’s hide it, remembered', async () => {
    const page = await renderWatchlists(CHART, sample());
    const panel = () => document.querySelector<HTMLElement>('section[aria-label="Watchlist"]');
    const shown = panel();
    if (shown === null) throw new Error('Expected the panel beside the chart');
    // The panel's own button, beside its menus.
    await tap(button('Hide the watchlist', shown));
    expect(panel()).toBeNull();
    expect(JSON.parse(localStorage.getItem(WATCHLIST_STORAGE_KEY) ?? '{}').panelOpen).toBe(false);
    await tap(button('Show the watchlist'));
    expect(panel()).not.toBeNull();
    // The toolbar's, outside the panel, hides it too.
    const toolbars = [
      ...document.querySelectorAll<HTMLButtonElement>('button[aria-label="Hide the watchlist"]'),
    ].filter((each) => panel()?.contains(each) !== true);
    expect(toolbars).toHaveLength(1);
    await tap(toolbars[0] as HTMLButtonElement);
    expect(panel()).toBeNull();
    expect(page.router.state.location.pathname).toBe('/chart');
  });

  it('starts closed beside a tablet’s chart', async () => {
    viewport(800);
    await renderWatchlists(CHART, sample(), () => hasText('Show the watchlist') || true);
    await until(() => document.querySelector('[aria-label="Show the watchlist"]') !== null);
    expect(document.querySelector('section[aria-label="Watchlist"]')).toBeNull();
    await tap(button('Show the watchlist'));
    await until(() => document.querySelector('[aria-label^="Watchlist: "]') !== null);
  });

  it('is not beside a phone’s chart: a phone has the Watchlist tab', async () => {
    viewport(400);
    const page = await renderWatchlists(
      CHART,
      sample(),
      () =>
        document.querySelector('[aria-label^="Add to "], [aria-label^="Remove from "]') !== null,
    );
    expect(document.querySelector('section[aria-label="Watchlist"]')).toBeNull();
    expect(document.querySelector('[aria-label="Show the watchlist"]')).toBeNull();
    const tab = [...document.querySelectorAll<HTMLAnchorElement>('nav a')].find(
      (link) => link.textContent === 'Watchlist',
    );
    expect(tab?.getAttribute('href')).toBe('/watchlist');
    await tap(tab as HTMLAnchorElement);
    await until(() => rowNames().length === 3);
    expect(page.router.state.location.pathname).toBe('/watchlist');
  });
});
