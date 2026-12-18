// The chart page over the shell's fake server and socket, with the real chart engine painting
// nowhere: the history then the live bars, the forming bar against a new one, the fetch after a
// gap, older pages, a timeframe change, the chart type and the scale, the theme, the host's size,
// the link, and every state (loading, empty, failed, a lost socket).
import { HISTORY_PAGE_SIZE, HISTORY_RETRY_AFTER_MS } from '@md/core/market/history';
import { fromBarBlock } from '@md/testkit/candles';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../../app/store.ts';
import {
  button,
  byLabel,
  byText,
  cleanup,
  click,
  FakeWebSocket,
  hasText,
  settle,
  type,
  viewport,
} from '../../app/testing.tsx';
import { chartPalette } from '../../app/theme.ts';
import { KEEPALIVE } from '../../ws/socket.ts';
import { zoneLabel } from '../settings/zone.ts';
import { bar, bars, HOUR, openMenu, pageOf, renderChart } from './testing.tsx';

const LINK = '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles';
const MARKET = { source: 'binance', symbol: 'BTCUSDT' };

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  useAppStore.getState().setTheme('dark');
});
afterEach(cleanup);

/** What the chart holds, as candles. */
function held(chart: { frame(): { candles: Float64Array } }) {
  return fromBarBlock(chart.frame().candles);
}

/** The page at `path` with `history` loaded and nothing older to page in. */
async function loaded(history = bars(0, 5), path = LINK) {
  const page = await renderChart(path);
  page.server.only().answer(pageOf(history, true));
  await settle();
  return page;
}

/** The server sends `message` on the page's socket. */
async function receive(message: unknown): Promise<void> {
  await act(async () => FakeWebSocket.last().receive(message));
  await settle();
}

/** A row of the open pull-down, by its label. */
function row(label: string): HTMLElement {
  const found = byText(label).closest<HTMLElement>('[role^="menuitem"]');
  if (found === null) throw new Error(`No row reads ${label}.`);
  return found;
}

/** Presses a key on the page, as the keyboard does on whatever has focus. */
async function press(init: KeyboardEventInit, target: EventTarget = document.body): Promise<void> {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle();
}

describe('history and live bars', () => {
  it('loads the newest page over REST, then subscribes to the live bars', async () => {
    const page = await renderChart(LINK);
    const request = page.server.only();
    expect(request.query).toEqual({ source: 'binance', symbol: 'BTCUSDT', timeframe: '1h' });
    expect(page.socket.sent).toContainEqual({
      type: 'subscribe_bars',
      id: 'b1',
      market: MARKET,
      timeframe: '1h',
    });
    expect(page.engine().frame().market).toEqual({ market: MARKET, timeframe: '1h' });
    request.answer(pageOf(bars(0, 5), true));
    await settle();
    expect(held(page.engine())).toEqual(bars(0, 5));
  });

  it('folds a bar of the forming open time into it, and a later one after it', async () => {
    const page = await loaded();
    const forming = bar(4, { close: 120, high: 121, volume: 50 });
    await receive({ type: 'bar', id: 'b1', candle: forming, final: false });
    expect(held(page.engine())).toEqual([...bars(0, 4), forming]);
    await receive({ type: 'bar', id: 'b1', candle: bar(5), final: false });
    expect(held(page.engine())).toEqual([...bars(0, 4), forming, bar(5)]);
    // The bar before the newest no longer changes: a late copy of it is dropped.
    await receive({ type: 'bar', id: 'b1', candle: bar(4, { close: 1 }), final: true });
    expect(held(page.engine())).toEqual([...bars(0, 4), forming, bar(5)]);
  });

  it('keeps the live bars that come before the history and folds them in after it', async () => {
    const page = await renderChart(LINK);
    await receive({ type: 'bar', id: 'b1', candle: bar(4, { close: 130 }), final: false });
    await receive({ type: 'bar', id: 'b1', candle: bar(5), final: false });
    expect(held(page.engine())).toEqual([]);
    page.server.only().answer(pageOf(bars(0, 5), true));
    await settle();
    expect(held(page.engine())).toEqual([...bars(0, 4), bar(4, { close: 130 }), bar(5)]);
  });

  it('shows the candle indicator while the history loads', async () => {
    const page = await renderChart(LINK);
    expect(document.querySelector('[aria-label="Loading the chart"]')).not.toBeNull();
    page.server.only().answer(pageOf(bars(0, 5), true));
    await settle();
    expect(document.querySelector('[aria-label="Loading the chart"]')).toBeNull();
  });

  it('says a market with no bars has none yet, until a live one comes', async () => {
    const page = await renderChart(LINK);
    page.server.only().answer(pageOf([], true));
    await settle();
    expect(hasText('No bars yet')).toBe(true);
    await receive({ type: 'bar', id: 'b1', candle: bar(0), final: false });
    expect(hasText('No bars yet')).toBe(false);
    expect(held(page.engine())).toEqual([bar(0)]);
  });
});

describe('failures', () => {
  it('says why the history did not load, and tries again on a press', async () => {
    const page = await renderChart(LINK);
    page.server.only().fail('provider_unavailable', 'Network error: HTTP 503');
    await settle();
    expect(hasText('The chart didn’t load')).toBe(true);
    expect(hasText('The data provider isn’t answering')).toBe(true);
    // Nothing live is followed for a chart that has no history.
    expect(page.socket.sent).toContainEqual({ type: 'unsubscribe', id: 'b1' });
    await click(button('Try again'));
    expect(page.socket.sent).toContainEqual(
      expect.objectContaining({ type: 'subscribe_bars', id: 'b2' }),
    );
    page.server.only().answer(pageOf(bars(0, 3), true));
    await settle();
    expect(hasText('The chart didn’t load')).toBe(false);
    expect(held(page.engine())).toEqual(bars(0, 3));
  });

  it('names a market the exchange does not have, and a server out of reach', async () => {
    const page = await renderChart(LINK);
    page.server.only().fail('unknown_market', 'Binance has no market BTCUSDT');
    await settle();
    expect(hasText('This market isn’t available')).toBe(true);
    expect(hasText('Market not found')).toBe(true);
    page.server.offline = true;
    await click(button('Try again'));
    expect(hasText('The server can’t be reached')).toBe(true);
  });

  it('says live updates stopped when the server ends the subscription, and starts it again', async () => {
    const page = await loaded();
    await receive({
      type: 'subscription_error',
      id: 'b1',
      code: 'provider_region_blocked',
      message: 'Bybit refuses this server’s region',
    });
    expect(hasText('Live updates stopped. Not available in this region')).toBe(true);
    await click(button('Try again'));
    expect(page.socket.sent).toContainEqual(
      expect.objectContaining({ type: 'subscribe_bars', id: 'b2' }),
    );
    // Bars may have come while it was stopped: they are fetched from the last one held.
    expect(page.server.only().query).toMatchObject({ from: String(bar(4).openTime) });
    expect(hasText(/Live updates stopped/)).toBe(false);
  });

  it('says the chart is not live while the socket reconnects', async () => {
    await loaded();
    expect(hasText('Not live')).toBe(false);
    await act(async () => FakeWebSocket.last().closeWith(1006));
    await settle();
    expect(hasText('Not live')).toBe(true);
  });
});

describe('a gap in the live bars', () => {
  it('after a reconnect, fetches again from the last bar and replaces what is held from there', async () => {
    const page = await loaded();
    await act(async () => FakeWebSocket.last().closeWith(1006));
    await act(async () => page.timers.advance(1_000));
    await act(async () => FakeWebSocket.last().open());
    await settle();
    // The new socket subscribes again and the gap is fetched.
    expect(FakeWebSocket.last().sent).toContainEqual(
      expect.objectContaining({ type: 'subscribe_bars', id: 'b1' }),
    );
    const refill = page.server.only();
    expect(refill.query).toEqual({
      source: 'binance',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      from: String(bar(4).openTime),
      to: String(page.clock.now + HOUR),
      limit: '5000',
    });
    const revised = bar(4, { close: 140, high: 141 });
    refill.answer(pageOf([revised, bar(5), bar(6)]));
    await settle();
    expect(held(page.engine())).toEqual([...bars(0, 4), revised, bar(5), bar(6)]);
    expect(hasText('Not live')).toBe(false);
  });

  it('fetches from the server’s `since`, and keeps the live bars that came meanwhile', async () => {
    const page = await loaded(bars(0, 8));
    await receive({
      type: 'series_reset',
      id: 'b1',
      reason: 'upstream_gap',
      since: bar(6).openTime,
    });
    const refill = page.server.only();
    expect(refill.query).toMatchObject({ from: String(bar(6).openTime) });
    // A live bar newer than the answer's copy of it wins.
    const live = bar(7, { close: 150, volume: 99 });
    await receive({ type: 'bar', id: 'b1', candle: live, final: false });
    refill.answer(pageOf([bar(6, { close: 90 }), bar(7)]));
    await settle();
    expect(held(page.engine())).toEqual([...bars(0, 6), bar(6, { close: 90 }), live]);
  });

  it('fetches every bar again after a revision of all of them', async () => {
    const page = await loaded(bars(0, 5));
    await receive({ type: 'series_reset', id: 'b1', reason: 'revised' });
    const reload = page.server.only();
    expect(reload.query).toEqual({ source: 'binance', symbol: 'BTCUSDT', timeframe: '1h' });
    reload.answer(pageOf(bars(2, 6), true));
    await settle();
    expect(held(page.engine())).toEqual(bars(2, 6));
  });

  it('says when the missed bars did not load, and fetches them again on a press', async () => {
    const page = await loaded();
    await receive({ type: 'series_reset', id: 'b1', reason: 'upstream_gap' });
    page.server.only().fail('provider_unavailable', 'Network error: HTTP 502');
    await settle();
    expect(hasText(/The bars missed while the connection was down didn’t load/)).toBe(true);
    await click(button('Try again'));
    const again = page.server.only();
    expect(again.query).toMatchObject({ from: String(bar(4).openTime) });
    again.answer(pageOf([bar(4), bar(5)]));
    await settle();
    expect(held(page.engine())).toEqual(bars(0, 6));
    expect(hasText(/missed while the connection was down/)).toBe(false);
  });

  it('asks again for the first page when the gap comes before it arrives', async () => {
    const page = await renderChart(LINK);
    const first = page.server.only();
    await receive({ type: 'series_reset', id: 'b1', reason: 'upstream_gap' });
    expect(first.aborted()).toBe(true);
    page.server.only().answer(pageOf(bars(0, 4), true));
    await settle();
    expect(held(page.engine())).toEqual(bars(0, 4));
  });
});

describe('older history', () => {
  it('pages in older bars as the first ones arrive and as the view nears the oldest', async () => {
    const page = await renderChart(LINK);
    page.server.only().answer(pageOf(bars(2000, 2500)));
    await settle();
    // The first bars ask for the page before them, ahead of the person scrolling back.
    const older = page.server.only();
    expect(older.query).toMatchObject({
      before: String(bar(2000).openTime),
      limit: String(HISTORY_PAGE_SIZE),
    });
    const viewport = page.engine().getViewport();
    older.answer(pageOf(bars(1000, 2000)));
    await settle();
    expect(held(page.engine())).toEqual(bars(1000, 2500));
    expect(page.engine().getViewport()).toEqual(viewport);
    expect(page.server.waiting()).toEqual([]);
    // Scrolled back near the oldest bar: the next page.
    await act(async () => page.engine().scrollToTime(bar(1050).openTime));
    const next = page.server.only();
    expect(next.query).toMatchObject({ before: String(bar(1000).openTime) });
    // Nothing older: paging stops.
    next.answer(pageOf([], true));
    await settle();
    await act(async () => page.engine().scrollToTime(bar(1010).openTime));
    expect(page.server.waiting()).toEqual([]);
    expect(held(page.engine())).toHaveLength(1500);
  });

  it('asks for one page at a time', async () => {
    const page = await renderChart(LINK);
    page.server.only().answer(pageOf(bars(2000, 2500)));
    await settle();
    await act(async () => page.engine().scrollToTime(bar(2010).openTime));
    await act(async () => page.engine().scrollToTime(bar(2020).openTime));
    expect(page.server.waiting()).toHaveLength(1);
  });

  it('waits after a failed page before the view asks again, unless the person does', async () => {
    const page = await renderChart(LINK);
    page.server.only().answer(pageOf(bars(2000, 2500)));
    await settle();
    page.server.only().fail('provider_unavailable', 'Network error: HTTP 503');
    await settle();
    expect(hasText('Older bars didn’t load. The data provider isn’t answering')).toBe(true);
    await act(async () => page.engine().scrollToTime(bar(2010).openTime));
    expect(page.server.waiting()).toEqual([]);
    page.clock.now += HISTORY_RETRY_AFTER_MS;
    await act(async () => page.engine().scrollToTime(bar(2030).openTime));
    expect(page.server.only().query).toMatchObject({ before: String(bar(2000).openTime) });
    page.server.only().fail('provider_unavailable', 'Network error: HTTP 503');
    await settle();
    await click(button('Try again'));
    page.server.only().answer(pageOf(bars(1500, 2000)));
    await settle();
    expect(held(page.engine())).toEqual(bars(1500, 2500));
    expect(hasText(/Older bars didn’t load/)).toBe(false);
  });
});

describe('the timeframe', () => {
  it('a pick unsubscribes the old stream, drops its late answers and loads the new one', async () => {
    const page = await renderChart(LINK);
    const hourly = page.server.only();
    await click(button('Timeframe: One-hour candles'));
    await click(button('4h'));
    expect(page.router.state.location.search).toBe(
      '?source=binance&symbol=BTCUSDT&timeframe=4h&type=candles',
    );
    expect(page.socket.sent).toContainEqual({ type: 'unsubscribe', id: 'b1' });
    expect(page.socket.sent).toContainEqual({
      type: 'subscribe_bars',
      id: 'b2',
      market: MARKET,
      timeframe: '4h',
    });
    expect(hourly.aborted()).toBe(true);
    const fourHourly = page.server.only();
    expect(fourHourly.query).toMatchObject({ timeframe: '4h' });
    // The old stream's bars no longer reach the chart.
    await receive({ type: 'bar', id: 'b1', candle: bar(9), final: false });
    const fours = [bar(0, { closeTime: bar(0).openTime + 4 * HOUR - 1 })];
    fourHourly.answer(pageOf(fours, true));
    await settle();
    expect(held(page.engine())).toEqual(fours);
    expect(page.engine().frame().market).toEqual({ market: MARKET, timeframe: '4h' });
  });

  it('charts a typed timeframe with Return, and says why text is no timeframe', async () => {
    const page = await loaded();
    await click(button('Timeframe: One-hour candles'));
    const field = byLabel('Timeframe');
    await type(field, '30s');
    expect(hasText("Seconds aren't supported")).toBe(true);
    await press({ key: 'Enter' }, field);
    expect(page.router.state.location.search).toContain('timeframe=1h');
    await type(field, '22m');
    expect(hasText('Chart 22m')).toBe(true);
    await press({ key: 'Enter' }, field);
    expect(page.router.state.location.search).toContain('timeframe=22m');
    expect(page.server.only().query).toMatchObject({ timeframe: '22m' });
  });

  it('moves the highlight with the arrows and warns of a timeframe the source cannot draw', async () => {
    const page = await loaded(
      bars(0, 5),
      '/chart?source=coin_gecko&symbol=bitcoin&timeframe=1h&type=line',
    );
    await click(button('Timeframe: One-hour candles'));
    const field = byLabel('Timeframe');
    expect(hasText("CoinGecko can't chart 1m")).toBe(false);
    // From 1h: Up keeps the column into the minutes, onto 1m.
    await press({ key: 'ArrowUp' }, field);
    expect(hasText("CoinGecko can't chart 1m")).toBe(true);
    await press({ key: 'ArrowRight' }, field);
    expect(hasText("CoinGecko can't chart 1m")).toBe(false);
    await press({ key: 'Enter' }, field);
    expect(page.router.state.location.search).toContain('timeframe=5m');
  });
});

describe('the chart type', () => {
  it('draws the type picked, building the bars of a price-based one from the market’s', async () => {
    const page = await loaded(bars(0, 30));
    await openMenu(button('Chart type: Candles'));
    // The types this version does not draw yet are hidden, not listed greyed.
    expect(hasText('Kagi')).toBe(false);
    expect(hasText('Not available yet')).toBe(false);
    expect(hasText('Line Break')).toBe(true);
    await click(row('Heikin Ashi'));
    expect(page.router.state.location.search).toContain('type=heikin_ashi');
    const frame = page.engine().frame();
    expect(frame.chartType).toBe('heikin_ashi');
    // The market's candles stay as they are; the chart draws Heikin Ashi bars built from them.
    expect(held(page.engine())).toEqual(bars(0, 30));
    const built = fromBarBlock(frame.bars);
    expect(built).toHaveLength(30);
    expect(built[1]?.open).toBe(((built[0]?.open ?? 0) + (built[0]?.close ?? 0)) / 2);
    // A live bar builds them again.
    await receive({
      type: 'bar',
      id: 'b1',
      candle: bar(29, { close: 200, high: 201 }),
      final: false,
    });
    const rebuilt = fromBarBlock(page.engine().frame().bars).at(-1);
    expect(rebuilt?.close).toBe((bar(29).open + 201 + bar(29).low + 200) / 4);
  });

  it('leaves the types it does not draw yet unpickable: they are not listed', async () => {
    const page = await loaded();
    await openMenu(button('Chart type: Candles'));
    await click(row('Renko'));
    expect(page.engine().frame().chartType).toBe('renko');
    await openMenu(button('Chart type: Renko'));
    expect(hasText('Point & Figure')).toBe(false);
    expect(page.router.state.location.search).toContain('type=renko');
  });

  it('draws a market of a line-only source as a line, its type button off', async () => {
    const page = await loaded(
      bars(0, 5),
      '/chart?source=polymarket&symbol=0xabc&timeframe=1h&type=bars',
    );
    expect(page.engine().frame().chartType).toBe('line');
    const typeButton = button('Chart type: Line');
    expect(typeButton.disabled).toBe(true);
    expect(typeButton.title).toBe('This market is drawn as a line');
  });
});

describe('the price scale', () => {
  it('the corner’s menu switches the mode and the button says which', async () => {
    const page = await loaded();
    await openMenu(button('Price scale: Regular'));
    expect(row('Percent').textContent).toContain('Alt+P');
    expect(row('Logarithmic').textContent).toContain('Alt+L');
    expect(row('Regular').getAttribute('aria-checked')).toBe('true');
    await click(row('Logarithmic'));
    expect(page.engine().frame().scale?.mode).toBe('logarithmic');
    expect(page.router.state.location.search).toContain('scale=logarithmic');
    expect(button('Price scale: Logarithmic')).toBeDefined();
  });

  it('sits in the cell where the price axis meets the time axis', async () => {
    const page = await loaded();
    const layout = page.engine().layout();
    const corner = button('Price scale: Regular');
    const left = Number.parseFloat(corner.style.left);
    const top = Number.parseFloat(corner.style.top);
    expect(left).toBeGreaterThanOrEqual(layout.plot.width);
    expect(top).toBeGreaterThanOrEqual(layout.plot.height);
    expect(corner.style.width).toBe('20px');
  });

  it('Alt+P and Alt+L switch the mode, again goes back to Regular, a field keeps them', async () => {
    const page = await loaded();
    const mode = () => page.engine().frame().scale?.mode;
    await press({ key: 'π', code: 'KeyP', altKey: true });
    expect(mode()).toBe('percent');
    await press({ key: '¬', code: 'KeyL', altKey: true });
    expect(mode()).toBe('logarithmic');
    await press({ key: '¬', code: 'KeyL', altKey: true });
    expect(mode()).toBe('regular');
    await click(button('Timeframe: One-hour candles'));
    await press({ key: 'π', code: 'KeyP', altKey: true }, byLabel('Timeframe'));
    expect(mode()).toBe('regular');
  });

  it('opens a link’s scale', async () => {
    const page = await loaded(bars(0, 5), `${LINK}&scale=indexed_to_100`);
    expect(page.engine().frame().scale?.mode).toBe('indexed_to_100');
    expect(button('Price scale: Indexed to 100')).toBeDefined();
  });
});

describe('the chart and the page', () => {
  it('paints in the app’s theme, following a switch', async () => {
    const page = await loaded();
    expect(page.engine().frame().theme.palette).toBe(chartPalette('dark'));
    await act(async () => useAppStore.getState().setTheme('light'));
    await settle();
    expect(page.engine().frame().theme.palette).toBe(chartPalette('light'));
  });

  it('takes the host’s size whenever it changes', async () => {
    const observed: ResizeObserverCallback[] = [];
    const real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        observed.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const page = await loaded();
      const host = document.querySelector<HTMLElement>('[aria-roledescription="chart"]');
      if (host === null) throw new Error('No chart host.');
      host.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
      await act(async () => {
        for (const callback of observed) callback([], {} as ResizeObserver);
      });
      expect(page.engine().frame().size).toEqual({ cssWidth: 400, cssHeight: 300, dpr: 1 });
    } finally {
      globalThis.ResizeObserver = real;
    }
  });

  it('opens with the person’s default timeframe and chart type', async () => {
    const page = await renderChart('/chart', {
      server: (server) => {
        server.settings = { defaultTimeframe: '4h', defaultChartType: 'area' };
      },
    });
    expect(page.server.only().query).toMatchObject({ timeframe: '4h' });
    expect(page.engine().frame().chartType).toBe('area');
    expect(page.router.state.location.search).toBe(
      '?source=binance&symbol=BTCUSDT&timeframe=4h&type=area',
    );
  });

  it('opens Bitcoin on Binance without a market in the link', async () => {
    const page = await renderChart('/chart');
    expect(page.server.only().query).toEqual({
      source: 'binance',
      symbol: 'BTCUSDT',
      timeframe: '1h',
    });
    expect(page.router.state.location.search).toBe(
      '?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles',
    );
  });

  it('says so when the link names no market the app knows', async () => {
    await renderChart('/chart?source=nowhere&symbol=BTCUSDT', {
      ready: () => hasText('This link names no market'),
    });
    expect(byText('Open BTCUSDT on Binance').getAttribute('href')).toBe(
      '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles',
    );
  });

  it('has a place in the navigation and a tab on a phone', async () => {
    viewport(390);
    await loaded();
    const tab = [...document.querySelectorAll('nav a')].find((link) =>
      link.textContent?.includes('Chart'),
    );
    expect(tab?.getAttribute('href')).toBe('/chart');
  });
});

describe('the time zone', () => {
  it('writes the chart’s times in the zone the settings name', async () => {
    const page = await renderChart(LINK, {
      server: (server) => {
        server.settings = { timeZone: 'Asia/Kolkata' };
      },
    });
    page.server.only().answer(pageOf(bars(0, 5), true));
    await settle();
    const frame = page.engine().frame();
    expect(frame.timeZone).toMatchObject({ zone: 'Asia/Kolkata', name: 'GMT+5:30' });
    expect(frame.timeZone.timestamp(Date.UTC(2026, 10, 24, 0, 0))).toBe('2026-11-24 05:30');
  });

  it('its name in the time axis’ corner opens the list, and a pick shows at once and is saved', async () => {
    const page = await loaded();
    const place = page.engine().frame().timeZone.place;
    if (place === null) throw new Error('the zone has no place on the axis');
    const corner = button(`Time zone: ${zoneLabel('local')}`);
    expect(Number.parseFloat(corner.style.left)).toBe(place.x);
    expect(Number.parseFloat(corner.style.top)).toBe(place.y);
    await click(corner);
    await type(byLabel('Search time zones'), 'new york');
    await click(button('America/New York'));
    expect(page.engine().frame().timeZone.zone).toBe('America/New_York');
    await settle();
    expect(page.server.settingsPatches).toEqual([{ timeZone: 'America/New_York' }]);
    expect(page.engine().frame().timeZone.zone).toBe('America/New_York');
    expect(button('Time zone: America/New York')).toBeDefined();
  });
});

describe('the countdown to the candle’s close', () => {
  it('shows while the setting is on and live updates come, on the page’s clock', async () => {
    const page = await loaded();
    expect(page.engine().frame().countdown).toBe(true);
    // The chart reads the page's wall clock.
    expect(page.options.at(-1)?.wallClock?.()).toBe(page.clock.now);
    await receive({
      type: 'subscription_error',
      id: 'b1',
      code: 'provider_region_blocked',
      message: 'Bybit refuses this server’s region',
    });
    expect(page.engine().frame().countdown).toBe(false);
    await click(button('Try again'));
    expect(page.engine().frame().countdown).toBe(true);
  });

  it('stays off when the setting is', async () => {
    const page = await renderChart(LINK, {
      server: (server) => {
        server.settings = { barCountdown: false };
      },
    });
    page.server.only().answer(pageOf(bars(0, 5), true));
    await settle();
    expect(page.engine().frame().countdown).toBe(false);
  });
});

describe('the second charts review', () => {
  it('R13: the chart reads the server’s clock once a pong has said how far it is', async () => {
    const page = await renderChart(
      '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles',
    );
    page.server.only().answer(pageOf(bars(0, 10)));
    await settle();
    const wallClock = page.options.at(-1)?.wallClock;
    if (wallClock === undefined) throw new Error('The chart was made with no wall clock.');
    expect(wallClock()).toBe(page.clock.now);
    // The server's clock runs half a minute ahead of this device's.
    await act(async () => page.timers.advance(KEEPALIVE.everyMs));
    const ping = page.socket.sent.findLast(
      (message) => (message as { readonly type?: string }).type === 'ping',
    ) as { readonly nonce: string };
    page.socket.receive({ type: 'pong', nonce: ping.nonce, serverTime: Date.now() + 30_000 });
    expect(Math.abs(wallClock() - page.clock.now - 30_000)).toBeLessThan(1_000);
  });
});
