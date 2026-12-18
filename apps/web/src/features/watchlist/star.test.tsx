// Ported from DegenView src/workspace/grid.rs (`favorite_tests`) (GPL-3.0-only): the star reads
// "on" for a market however its row is spelled.
// Then the toolbar's star on the chart page: it adds the charted market to the list the panel
// shows and takes it out, says why when it cannot, and waits for the lists; and the seam the
// symbol picker's add mode calls (`useWatchlistActions`).
import type { SearchResult } from '@md/protocol/market';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineFeature } from '../../app/feature.ts';
import {
  button,
  byText,
  cleanup,
  click,
  FakeWebSocket,
  hasText,
  settle,
  viewport,
} from '../../app/testing.tsx';
import { useWatchlistActions } from './actions.ts';
import type { WriteOutcome } from './notices.ts';
import { useWatchlistUi } from './store.ts';
import {
  favorites,
  forgetWatchlists,
  listOf,
  renderWatchlists,
  row,
  WatchlistServer,
} from './testing.tsx';

const CHART = '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles';

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  forgetWatchlists();
});
afterEach(cleanup);

/** The star, whatever it reads now. */
function star(): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(
    'button[aria-label^="Add to "], button[aria-label^="Remove from "], button[aria-label="Watchlists unavailable"]',
  );
  if (found === null) throw new Error('No star.');
  return found;
}

async function tap(element: HTMLElement): Promise<void> {
  await click(element);
  await settle();
}

describe('the star', () => {
  it('adds the charted market to the list shown, named as its exchange writes it', async () => {
    const server = new WatchlistServer([favorites('ETHUSDT')]);
    await renderWatchlists(
      '/chart?source=binance&symbol=btcusdt&timeframe=1h&type=candles',
      server,
    );
    expect(star().getAttribute('aria-label')).toBe('Add to Favorites');
    expect(star().getAttribute('aria-pressed')).toBe('false');
    await tap(star());
    expect(server.writes.at(-1)?.body).toEqual({
      revision: 0,
      entry: {
        kind: 'market',
        market: { source: 'binance', symbol: 'btcusdt' },
        name: 'BTCUSDT',
        label: 'BTCUSDT',
      },
    });
    expect(star().getAttribute('aria-label')).toBe('Remove from Favorites');
    expect(star().getAttribute('aria-pressed')).toBe('true');
    // The panel shows it at once, lit as the chart's market.
    expect(row('btcusdt').getAttribute('aria-current')).toBe('true');
  });

  it('the_star_is_on_for_a_favorite_spelled_differently_from_the_chart', async () => {
    const server = new WatchlistServer([favorites('btc', 'coinbase:ETH/USD')]);
    await renderWatchlists(CHART, server);
    expect(star().getAttribute('aria-label')).toBe('Remove from Favorites');
    // Taking it out removes the row however it is spelled.
    await tap(star());
    expect(server.symbols('Favorites')).toEqual(['COINBASE:ETH-USD']);
    expect(star().getAttribute('aria-label')).toBe('Add to Favorites');
  });

  it('adds to the list the panel shows, not always Favorites', async () => {
    const server = new WatchlistServer([favorites(), listOf('Crypto', [])]);
    useWatchlistUi.setState({ picked: server.list('Crypto').id });
    await renderWatchlists(CHART, server);
    expect(star().getAttribute('aria-label')).toBe('Add to Crypto');
    await tap(star());
    expect(server.symbols('Crypto')).toEqual(['BINANCE:BTCUSDT']);
    expect(server.symbols('Favorites')).toEqual([]);
  });

  it('says why it could not add, until dismissed; finding it already in is no failure', async () => {
    const server = new WatchlistServer([favorites()]);
    await renderWatchlists(CHART, server);
    server.refusals.push({ code: 'watchlist_full' });
    await tap(star());
    expect(byText('Watchlist Full')).toBeDefined();
    expect(hasText('A watchlist holds at most 5000 items.')).toBe(true);
    await tap(button('Dismiss'));
    expect(hasText('Watchlist Full')).toBe(false);
    server.refusals.push({ code: 'watchlist_duplicate_market' });
    await tap(star());
    expect(hasText('Already in Watchlist')).toBe(false);
  });

  it('waits for the lists, and is off while they cannot be read', async () => {
    const server = new WatchlistServer([favorites()]);
    server.listFailure = 'internal_error';
    await renderWatchlists(CHART, server, () => hasText('Watchlists didn’t load'));
    expect(star().getAttribute('aria-label')).toBe('Watchlists unavailable');
    expect(star().disabled).toBe(true);
  });

  it('is on a phone’s chart too', async () => {
    viewport(400);
    const server = new WatchlistServer([favorites()]);
    await renderWatchlists(CHART, server, () => star().disabled === false);
    await tap(star());
    expect(server.symbols('Favorites')).toEqual(['BINANCE:BTCUSDT']);
  });
});

describe('the symbol picker’s add mode (useWatchlistActions)', () => {
  const hit: SearchResult = {
    market: { source: 'alpaca', symbol: 'AAPL' },
    symbol: 'AAPL',
    name: 'Apple Inc.',
    kind: 'stock',
  };

  /** A page that does what the picker will: show the list, add a hit, say how it went. */
  function Probe() {
    const actions = useWatchlistActions();
    const [outcome, setOutcome] = useState<WriteOutcome | null>(null);
    return (
      <div>
        <p>Target: {actions.list?.name ?? 'none'}</p>
        <p>{actions.contains(hit.market) ? 'Already in' : 'Not in'}</p>
        <button type="button" onClick={() => void actions.add(hit).then(setOutcome)}>
          Add the hit
        </button>
        <p>{outcome === null ? '' : outcome.ok ? 'Added' : `Refused: ${outcome.code}`}</p>
      </div>
    );
  }
  const probe = defineFeature({ id: 'probe', routes: [{ path: 'probe', Component: Probe }] });

  it('adds a hit to the current list and knows what is in it', async () => {
    const server = new WatchlistServer([favorites(), listOf('Stocks', [])]);
    useWatchlistUi.setState({ picked: server.list('Stocks').id });
    await renderWatchlists('/probe', server, () => hasText('Target: Stocks'), [probe]);
    expect(hasText('Not in')).toBe(true);
    await tap(button('Add the hit'));
    expect(hasText('Added')).toBe(true);
    expect(hasText('Already in')).toBe(true);
    expect(server.list('Stocks').entries).toEqual([
      expect.objectContaining({
        market: { source: 'alpaca', symbol: 'AAPL' },
        name: 'Apple Inc.',
        label: 'AAPL',
      }),
    ]);
    await act(async () => {
      server.refusals.push({ code: 'watchlist_duplicate_market' });
    });
    await tap(button('Add the hit'));
    expect(hasText('Refused: watchlist_duplicate_market')).toBe(true);
  });
});
