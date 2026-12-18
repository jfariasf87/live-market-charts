// Test support for the drawing UI: the chart page over a server that also holds every market's
// drawings (`PUT /drawings` checks the revision, as the server's own route does) and the settings,
// and a chart made by the chart's own pointer rig (`Rig`, the real engine and interaction, painting
// nowhere) with the page's drawing layer on it, so a test draws on the chart as a hand does. The
// save's wait runs on the shell's fake timers. Only tests import it.
import type { ChartOptions, Point, Projection } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { Rig } from '@md/chart/testing';
import { applyBatch } from '@md/core/drawing/model';
import { marketKey } from '@md/core/market/instrument';
import type { MarketRef } from '@md/protocol/base';
import type {
  Drawing,
  DrawingCommandBatch,
  MarketDrawings,
  ReplaceDrawingsBody,
  StoredDrawing,
} from '@md/protocol/drawing';
import type { ErrorCode } from '@md/protocol/errors';
import type { SettingsDocument } from '@md/protocol/settings';
import { act } from 'react';
import { FakeTimers, FakeWebSocket, problemOf, renderApp, settle } from '../../app/testing.tsx';
import type { ChartSeams } from '../chart/ChartPage.tsx';
import { chartFeature } from '../chart/feature.tsx';
import { bars, ChartServer, HOUR, pageOf } from '../chart/testing.tsx';
import { SAVE_DELAY } from './session.ts';

export const LINK = '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles';
export const MARKET: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };

/** Two points well inside the rig's plot, and two more (DegenView's `POINTS`). */
export const POINTS: readonly Point[] = [
  { x: 200, y: 150 },
  { x: 420, y: 260 },
  { x: 300, y: 330 },
  { x: 500, y: 120 },
];

function json(status: number, body: unknown, type = 'application/json'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
}

/** The chart's server, holding each market's drawings and the settings. */
export class DrawingServer extends ChartServer {
  readonly sets = new Map<string, MarketDrawings>();
  readonly puts: ReplaceDrawingsBody[] = [];
  /** Whether each of `puts` was sent to outlive the page (`fetch`'s `keepalive`). */
  readonly keepalive: boolean[] = [];
  /** Reads of the drawings fail with this; `null` answers them. */
  failGet: ErrorCode | null = null;
  /** Writes fail with this; `null` takes them. */
  failPut: ErrorCode | null = null;
  readonly #chart: typeof fetch = (this as ChartServer).fetch;

  constructor() {
    super();
    this.settings = { magnet: 'off', keepDrawing: true };
  }

  /** The market's set as the server holds it. */
  set(market: MarketRef = MARKET): MarketDrawings {
    return this.sets.get(marketKey(market)) ?? { market, revision: 0, drawings: [] };
  }

  /** Someone else writes `drawings` (another tab): the revision moves on. */
  writeElsewhere(drawings: readonly StoredDrawing[], market: MarketRef = MARKET): void {
    const held = this.set(market);
    this.sets.set(marketKey(market), {
      market,
      revision: held.revision + 1,
      drawings: [...drawings],
    });
  }

  override readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    if (url.pathname === '/api/drawings') {
      this.calls.push(`${method} ${url.pathname}`);
      const problem = (code: ErrorCode) =>
        json(problemOf(code).status, problemOf(code), 'application/problem+json');
      if (method === 'GET') {
        if (this.failGet !== null) return problem(this.failGet);
        const source = url.searchParams.get('source') ?? '';
        const symbol = url.searchParams.get('symbol') ?? '';
        return json(200, this.set({ source, symbol } as MarketRef));
      }
      const body = JSON.parse(String(init?.body)) as ReplaceDrawingsBody;
      this.puts.push(body);
      this.keepalive.push(init?.keepalive === true);
      if (this.failPut !== null) return problem(this.failPut);
      const held = this.set(body.market);
      if (held.revision !== body.revision) {
        const conflict = problemOf('revision_conflict', { revision: held.revision });
        return json(conflict.status, conflict, 'application/problem+json');
      }
      const saved: MarketDrawings = {
        market: body.market,
        revision: held.revision + 1,
        drawings: body.drawings,
      };
      this.sets.set(marketKey(body.market), saved);
      return json(200, saved);
    }
    if (url.pathname === '/api/settings' && method === 'PATCH') {
      this.calls.push(`${method} ${url.pathname}`);
      const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
      this.settings = { ...this.settings, ...patch };
      return json(200, { revision: 2, settings: this.settings } satisfies SettingsDocument);
    }
    return this.#chart(input, init);
  };
}

/** Lets the page run until `done` holds: its code arrives by a dynamic import. */
async function until(done: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('The page never got there.');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  await settle();
}

/** What a drawing page is set up with. */
export interface DrawingPageOptions {
  readonly server?: DrawingServer;
  readonly path?: string;
  /** The drawings answer before the chart's bars: the page is ready to draw on when it opens. */
  readonly ready?: boolean;
}

/** The chart page with its drawing tools, over `server`, its bars loaded and its drawings read. */
export async function renderDrawingPage(options: DrawingPageOptions = {}) {
  const server = options.server ?? new DrawingServer();
  const timers = new FakeTimers();
  const rigs: Rig[] = [];
  const clock = { now: 1_699_999_200_000 + 300 * HOUR };
  const seams: ChartSeams = {
    createChart: (_host: HTMLElement, chartOptions: ChartOptions): ChartEngine => {
      const rig = new Rig(
        chartOptions.drawings === undefined ? {} : { port: chartOptions.drawings },
      );
      rig.engine.setPalette(chartOptions.palette);
      rigs.push(rig);
      return rig.engine;
    },
    now: () => clock.now,
    timer: timers.timer,
  };
  const app = renderApp({
    server,
    path: options.path ?? LINK,
    features: [chartFeature(seams)],
    timers,
  });
  await until(() => rigs.length > 0 && FakeWebSocket.made.length > 0);
  await act(async () => FakeWebSocket.last().open());
  if (options.ready !== false) {
    await until(() => server.waiting().length > 0);
    server.only().answer(pageOf(bars(0, 200), true));
    await settle();
  }
  const rig = (): Rig => {
    const made = rigs.at(-1);
    if (made === undefined) throw new Error('No chart was made.');
    return made;
  };
  return { ...app, server, timers, clock, rigs, rig };
}

export type DrawingPage = Awaited<ReturnType<typeof renderDrawingPage>>;

/** Lets the save's wait run out, and the save land. */
export async function saved(page: DrawingPage): Promise<void> {
  await act(async () => page.timers.advance(SAVE_DELAY));
  await settle();
}

/** A click on the chart at `point`, as a hand makes it. */
export async function clickChart(page: DrawingPage, point: Point, shiftKey = false): Promise<void> {
  await act(async () => {
    page.rig().press(point, { shiftKey });
    page.rig().release(point, { shiftKey });
  });
  await settle(2);
}

/** A double-click on the chart at `point`. */
export async function doubleClickChart(page: DrawingPage, point: Point): Promise<void> {
  await act(async () => {
    for (let press = 0; press < 2; press += 1) {
      page.rig().press(point);
      page.rig().release(point);
    }
  });
  await settle(2);
}

/** A right-click on the chart at `point`. */
export async function rightClickChart(page: DrawingPage, point: Point): Promise<void> {
  await act(async () => {
    page.rig().send('move', point, { button: null });
    page.rig().send('down', point, { button: 'secondary', pressed: false });
    page.rig().send('up', point, { button: 'secondary' });
  });
  await settle(2);
}

/** A drag on the chart from `from` to `to`. */
export async function dragChart(page: DrawingPage, from: Point, to: Point): Promise<void> {
  await act(async () => page.rig().drag(from, to.x - from.x, to.y - from.y));
  await settle(2);
}

/** The drawings the chart holds now, bottom first. */
export function charted(page: DrawingPage): readonly StoredDrawing[] {
  return page.rig().frame().drawings.list;
}

/** The newest drawing on the chart. */
export function newest(page: DrawingPage): Drawing {
  const row = charted(page).at(-1);
  if (row === undefined) throw new Error('No drawing is on the chart.');
  return row as Drawing;
}

/** The anchors under `points` on the chart now. */
export function anchorsAt(screen: Screen, points: readonly Point[]) {
  const projection = 'rig' in screen ? screen.rig().frame().projection : screen;
  return points.map((point) => ({
    time: projection.timeAt(projection.indexAt(point.x)),
    price: projection.priceAt(point.y),
  }));
}

/** Where the chart's points are: a page's now, or the view every page opens on. */
type Screen = DrawingPage | Projection;

let opening: Projection | null = null;

/**
 * The view every drawing page opens on (the rig's window over `bars(0, 200)`), read once off a page
 * that is then taken down, so a test can place its drawings before its own page reads them.
 */
export async function openingView(): Promise<Projection> {
  if (opening !== null) return opening;
  const page = await renderDrawingPage();
  opening = page.rig().frame().projection;
  page.unmount();
  FakeWebSocket.reset();
  return opening;
}

/** A trend line between two points, as stored. */
export function lineAt(
  screen: Screen,
  id: string,
  a: Point,
  b: Point,
  extra: Partial<Drawing> = {},
): Drawing {
  const [first, second] = anchorsAt(screen, [a, b]);
  if (first === undefined || second === undefined) throw new Error('no anchors');
  return { id, tool: 'trend_line', anchors: [first, second], ...extra };
}

/** A server holding `drawings` for BTCUSDT before the page reads them. */
export function serverWith(drawings: readonly StoredDrawing[]): DrawingServer {
  const server = new DrawingServer();
  server.sets.set(marketKey(MARKET), { market: MARKET, revision: 1, drawings: [...drawings] });
  return server;
}

/** A key pressed on whatever has the keyboard (the page itself by default). */
export async function press(
  init: KeyboardEventInit,
  target: EventTarget = document.body,
): Promise<void> {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle(2);
}

/** Opens a Radix pull-down as a press of the primary button does. */
export async function pointerDown(element: Element): Promise<void> {
  const press = async () => {
    await act(async () => {
      element.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    await settle(2);
  };
  if (element.getAttribute('aria-haspopup') !== 'menu') {
    await press();
    return;
  }
  // A menu's trigger: its menu opens in a moment, which a loaded machine makes longer.
  await openUntil(press, () =>
    element.getAttribute('aria-expanded') === 'true'
      ? document.querySelector('[role="menu"]')
      : null,
  );
}

/**
 * Opens something with `open` until `shown` finds it. A menu just picked from closes first: its
 * focus going back to its trigger a moment later would dismiss what opens meanwhile, which a
 * loaded machine makes likelier than a hand ever does.
 */
export async function openUntil<T>(
  open: () => Promise<void>,
  shown: () => T | null | undefined,
): Promise<T> {
  await appear(() => (document.querySelector('[role="menu"]') === null ? true : null));
  await settle(2);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const found = shown();
    if (found !== null && found !== undefined) return found;
    await open();
    const appeared = await appear(shown, 1_500).catch(() => null);
    if (appeared !== null) return appeared;
  }
  return appear(shown);
}

/** What `find` finds once the page has had time to show it; fails after `ms` of real time. */
export async function appear<T>(find: () => T | null | undefined, ms = 5_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = find();
    if (found !== null && found !== undefined) return found;
    if (Date.now() > end) throw new Error('It never showed.');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

/** The set `batch` leaves of `drawings`. */
export function applied(
  drawings: readonly StoredDrawing[],
  batch: DrawingCommandBatch,
): StoredDrawing[] {
  return applyBatch(drawings, batch).drawings;
}
