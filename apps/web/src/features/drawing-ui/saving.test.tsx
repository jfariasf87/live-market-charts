// A market's drawings saved through `PUT /drawings` on the real chart page: after the changes
// stop, with the revision read, and back on a reload and when the market is charted again; a set
// written elsewhere meanwhile taken in; a save that failed said so, with Try again; the save of a
// page being left sent with keepalive, and leaving asking first only while a change is unsaved;
// and another market's drawings never shown.
import type { Point } from '@md/chart/api';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../app/store.ts';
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
import { bars, pageOf } from '../chart/testing.tsx';
import { useDrawingToolsUi } from './prefs.ts';
import { SAVE_DELAY } from './session.ts';
import {
  charted,
  clickChart,
  type DrawingPage,
  DrawingServer,
  LINK,
  lineAt,
  openingView,
  POINTS,
  renderDrawingPage,
  saved,
} from './testing.tsx';

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  useAppStore.getState().setTheme('dark');
  localStorage.clear();
  useDrawingToolsUi.getState().reload();
});
afterEach(cleanup);
vi.setConfig({ testTimeout: 60_000 });

const P = POINTS as readonly Point[];

/** Draws a trend line from point `a` to point `b`. */
async function drawLine(page: DrawingPage, a: number, b: number): Promise<void> {
  if (page.rig().frame().drawings.armed !== 'trend_line') await click(button('Trend line'));
  await clickChart(page, P[a] as Point);
  await clickChart(page, P[b] as Point);
}

const ETH = '/chart?source=binance&symbol=ETHUSDT&timeframe=1h&type=candles';

describe('saving drawings', () => {
  it('saves once the changes stop, and the drawings come back on a reload', async () => {
    const page = await renderDrawingPage();
    await drawLine(page, 0, 1);
    await act(async () => page.timers.advance(SAVE_DELAY - 1));
    expect(page.server.puts, 'nothing while it waits').toEqual([]);
    await drawLine(page, 2, 3);
    await saved(page);
    expect(page.server.puts).toHaveLength(1);
    expect(page.server.puts[0]?.revision).toBe(0);
    expect(page.server.set().drawings).toEqual(charted(page));
    // A reload reads them back.
    cleanup();
    FakeWebSocket.reset();
    const again = await renderDrawingPage({ server: page.server });
    expect(charted(again).map((row) => row.id)).toEqual(
      page.server.set().drawings.map((row) => row.id),
    );
  });

  it('shows each market its own drawings, and a market’s again when it is charted again', async () => {
    const page = await renderDrawingPage();
    await drawLine(page, 0, 1);
    await saved(page);
    const btc = charted(page);
    await act(async () => page.router.navigate(ETH));
    await settle();
    // Another market's drawings never show, not even while its own are read.
    expect(charted(page)).toEqual([]);
    const request = page.server.waiting().at(-1);
    request?.answer(pageOf(bars(0, 200), true));
    await settle();
    expect(page.server.calls.filter((call) => call === 'GET /api/drawings')).toHaveLength(2);
    expect(charted(page)).toEqual([]);
    await act(async () => page.router.navigate(LINK));
    await settle();
    page.server
      .waiting()
      .at(-1)
      ?.answer(pageOf(bars(0, 200), true));
    await settle();
    expect(charted(page)).toEqual(btc);
  });

  it('saves what waits when the market changes', async () => {
    const page = await renderDrawingPage();
    await drawLine(page, 0, 1);
    await act(async () => page.router.navigate(ETH));
    await settle();
    expect(page.server.set().drawings, 'saved without waiting').toHaveLength(1);
  });

  it('takes in a set written elsewhere since it was read, its changes applied again to it', async () => {
    const view = await openingView();
    const server = new DrawingServer();
    const page = await renderDrawingPage({ server });
    // Another tab saves a line first.
    server.writeElsewhere([lineAt(view, 'theirs', P[2] as Point, P[3] as Point)]);
    await drawLine(page, 0, 1);
    await saved(page);
    expect(
      server.puts.map((put) => put.revision),
      'refused once, then sent on theirs',
    ).toEqual([0, 1]);
    expect(server.set().drawings).toHaveLength(2);
    expect(charted(page).map((row) => row.id)).toContain('theirs');
    expect(hasText(/aren’t saved/)).toBe(false);
  });

  it('says a save failed, keeps the drawing, and saves it on Try again', async () => {
    const page = await renderDrawingPage();
    page.server.failPut = 'storage_unavailable';
    await drawLine(page, 0, 1);
    await saved(page);
    expect(hasText(/Your latest drawing changes aren’t saved/)).toBe(true);
    expect(charted(page), 'the drawing stays on the chart').toHaveLength(1);
    page.server.failPut = null;
    await click(byText('Try again'));
    await settle();
    expect(hasText(/aren’t saved/)).toBe(false);
    expect(page.server.set().drawings).toHaveLength(1);
  });

  it('saves what waits when the page is put away, with keepalive', async () => {
    const page = await renderDrawingPage();
    await drawLine(page, 0, 1);
    await act(async () => {
      globalThis.dispatchEvent(new Event('pagehide'));
    });
    await settle();
    expect(page.server.set().drawings).toHaveLength(1);
    expect(page.server.keepalive).toEqual([true]);
  });

  it('sends an ordinary save without keepalive', async () => {
    const page = await renderDrawingPage();
    await drawLine(page, 0, 1);
    await saved(page);
    expect(page.server.keepalive).toEqual([false]);
  });

  it('asks before leaving only while a drawing change is not saved', async () => {
    const leavingAsks = () => {
      const event = new Event('beforeunload', { cancelable: true });
      globalThis.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const page = await renderDrawingPage();
    expect(leavingAsks(), 'nothing to lose').toBe(false);
    await drawLine(page, 0, 1);
    expect(leavingAsks(), 'waiting for its save').toBe(true);
    page.server.failPut = 'storage_unavailable';
    await saved(page);
    expect(leavingAsks(), 'its save failed').toBe(true);
    page.server.failPut = null;
    await click(byText('Try again'));
    await settle();
    expect(leavingAsks(), 'saved').toBe(false);
    expect(page.server.keepalive, 'a save while the page stays is an ordinary one').toEqual([
      false,
      false,
    ]);
  });
});
