// Test support for indicators on the chart: the chart page's fake server with the saved scripts'
// routes, the page over the real chart engine painting nowhere and the real PineTS adapter in
// this thread, and ways to find the picker, its cards and the chart's chips. Only tests import it.
import type { ChartEngine } from '@md/chart/engine';
import { testEngine as chartTestEngine } from '@md/chart/testing';
import type { ErrorCode } from '@md/protocol/errors';
import type { Script } from '@md/protocol/pine';
import { act } from 'react';
import { FakeTimers, FakeWebSocket, problemOf, renderApp, settle } from '../../app/testing.tsx';
import { chartFeature } from '../chart/feature.tsx';
import { bars, ChartServer, pageOf } from '../chart/testing.tsx';
import { type TestEngine, testEngine } from '../pine-runtime/testing.ts';
import { useIndicatorsStore } from './store.ts';

function json(status: number, body: unknown, type = 'application/json'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
}

/** A saved script as the server keeps it. */
export function savedScript(
  id: string,
  name: string,
  source: string,
  kind: Script['kind'],
): Script {
  return { id, name, kind, source, createdAt: 1, updatedAt: 1, revision: 0 };
}

/** DegenView's sample library: an indicator and a strategy. */
export const SAMPLE_SCRIPTS: readonly Script[] = [
  savedScript(
    'a',
    'Alpha Script',
    '//@version=6\nindicator("Alpha", overlay = true)\nplot(close * 2)\n',
    'indicator',
  ),
  savedScript(
    'b',
    'Beta Strategy',
    '//@version=6\nstrategy("Beta", overlay = true)\nif close > open\n    strategy.entry("L", strategy.long)\n',
    'strategy',
  ),
];

/** The chart page's server with `GET /scripts` and `GET /scripts/:id`. */
export class IndicatorServer extends ChartServer {
  scripts: readonly Script[] = SAMPLE_SCRIPTS;
  /** The scripts' routes fail with this. */
  scriptsFail: ErrorCode | null = null;
  readonly #chart: typeof fetch = (this as ChartServer).fetch;

  override readonly fetch: typeof fetch = (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (!url.pathname.startsWith('/api/scripts')) return this.#chart(input, init);
    this.calls.push(`GET ${url.pathname}`);
    if (this.scriptsFail !== null) {
      const problem = problemOf(this.scriptsFail);
      return Promise.resolve(json(problem.status, problem, 'application/problem+json'));
    }
    if (url.pathname === '/api/scripts') {
      const scripts = this.scripts.map(({ source: _source, ...summary }) => summary);
      return Promise.resolve(json(200, { scripts }));
    }
    const id = decodeURIComponent(url.pathname.slice('/api/scripts/'.length));
    const script = this.scripts.find((each) => each.id === id);
    if (script === undefined) {
      const problem = problemOf('not_found');
      return Promise.resolve(json(problem.status, problem, 'application/problem+json'));
    }
    return Promise.resolve(json(200, script));
  };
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

/** Forgets what the indicators remembered, as a new page does (the browser's storage stays). */
export function reloadIndicators(): void {
  useIndicatorsStore.setState({ loaded: false, instances: [], favorites: [] });
}

/** Where the test candles start: 2023-11-14T22:00:00Z (the chart page's tests' own start). */
const START = 1_699_999_200_000;
const HOUR = 3_600_000;

/** The chart page at `path` over an `IndicatorServer`, its history answered with 30 hourly bars. */
export async function renderIndicators(
  path = '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles',
  setup?: (server: IndicatorServer) => void,
  setupEngine?: (pine: TestEngine) => void,
) {
  const server = new IndicatorServer();
  setup?.(server);
  const timers = new FakeTimers();
  timers.now = START + 40 * HOUR;
  const pine: TestEngine = await testEngine();
  setupEngine?.(pine);
  const engines: ChartEngine[] = [];
  const chart = chartFeature({
    createChart: (_host, options) => {
      const made = chartTestEngine({ palette: options.palette });
      engines.push(made);
      return made;
    },
    now: () => timers.now,
    pine: { engine: () => pine.engine, timer: timers.timer },
  });
  const app = renderApp({ server, path, features: [chart], timers });
  await until(() => engines.length > 0 && FakeWebSocket.made.length > 0);
  await act(async () => FakeWebSocket.last().open());
  if (server.waiting().length > 0) server.only().answer(pageOf(bars(0, 30), true));
  await settled();
  const engine = (): ChartEngine => {
    const made = engines.at(-1);
    if (made === undefined) throw new Error('No chart was made.');
    return made;
  };
  return { ...app, server, timers, pine, engine };
}

/** Lets the page and the engine's runs finish. */
export async function settled(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();
  }
}

/** Presses `key` on what has the keyboard. */
export async function press(key: string, init: KeyboardEventInit = {}): Promise<void> {
  const target = document.activeElement ?? document.body;
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    );
  });
  await settled();
}

/** The picker's search field; `null` while it is closed. */
export function searchField(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('input[aria-label="Search indicators"]');
}

/** The titles of the cards listed, in order. */
export function cards(): string[] {
  return [...document.querySelectorAll('[role="option"]')].map(
    (card) => card.getAttribute('aria-label') ?? '',
  );
}

/** The card selected, by its title. */
export function selectedCard(): string | null {
  return (
    document.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('aria-label') ??
    null
  );
}

/** The names of the chart's chips, left to right. */
export function chips(): string[] {
  const strip = document.querySelector('[aria-label="Indicators on the chart"]');
  if (strip === null) return [];
  return [...strip.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')]
    .filter((chip) => !/more indicators?$/.test(chip.getAttribute('aria-label') ?? ''))
    .map((chip) => chip.textContent?.trim() ?? '');
}

/** The chart's instances' plot `index` values (`null` for `na`), by instance name. */
export function plotted(chart: ChartEngine, name: string, index = 0): (number | null)[] {
  const frame = chart.frame().pine.find((each) => each.placement.name === name);
  const values = frame?.output.plots[index]?.values;
  return values === undefined
    ? []
    : [...values].map((value) => (Number.isNaN(value) ? null : value));
}

/** The history's closes from bar `from` to `to` (the chart page's test bars close at 101 + index). */
export function closesOf(from: number, to: number): number[] {
  return Array.from({ length: to - from }, (_, offset) => 101 + from + offset);
}
