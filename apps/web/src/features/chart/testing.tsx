// Test support for the chart page: the shell's fake server with the candle and layout routes on
// top, whose candle requests wait until a test answers them and whose layouts are held in memory
// with revision checks; the page's seams with the real chart engine painting nowhere (happy-dom
// has no 2D canvas), so a test reads the bars, the type and the scale off its frame; candles easy
// to tell apart; and opening a pull-down as a pointer does. Only tests import it.
import type { ChartOptions } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { testEngine } from '@md/chart/testing';
import type { Candle } from '@md/protocol/base';
import type { ErrorCode } from '@md/protocol/errors';
import {
  CreateLayoutBody,
  DuplicateLayoutBody,
  type Layout,
  type LayoutSummary,
  RenameLayoutBody,
  UpdateLayoutBody,
} from '@md/protocol/layout';
import type { CandlesPage } from '@md/protocol/market';
import { act } from 'react';
import {
  FakeServer,
  FakeTimers,
  FakeWebSocket,
  problemOf,
  renderApp,
  settle,
} from '../../app/testing.tsx';
import type { ChartSeams } from './ChartPage.tsx';
import { chartFeature } from './feature.tsx';

export const HOUR = 3_600_000;
/** Where test candles start: 2023-11-14T22:00:00Z, on the hour. */
const START = 1_699_999_200_000;

/** Bar `index` of an hourly series: its prices climb by one a bar, so every bar reads apart. */
export function bar(index: number, change: Partial<Candle> = {}): Candle {
  return {
    openTime: START + index * HOUR,
    closeTime: START + (index + 1) * HOUR - 1,
    open: 100 + index,
    high: 102 + index,
    low: 99 + index,
    close: 101 + index,
    volume: 10 + index,
    ...change,
  };
}

/** Bars `from` up to `to` (not included). */
export function bars(from: number, to: number): Candle[] {
  return Array.from({ length: to - from }, (_, offset) => bar(from + offset));
}

/** A page of `candles`, as the server answers. */
export function pageOf(candles: readonly Candle[], historyExhausted = false): CandlesPage {
  return {
    candles: [...candles],
    historyExhausted,
    ...(candles[0] === undefined ? {} : { oldestCompleteOpenTime: candles[0].openTime }),
  };
}

/** A candle request the page made, waiting for the test's answer. */
export interface CandleRequest {
  /** The query as sent. */
  readonly query: Readonly<Record<string, string>>;
  /** The page gave up on it. */
  readonly aborted: () => boolean;
  answer(page: CandlesPage): void;
  fail(code: ErrorCode, detail?: string): void;
}

/** A recorded `PUT /api/layouts/:id` write. */
export interface LayoutPutRecord {
  readonly id: string;
  readonly body: UpdateLayoutBody;
  /** It was sent to outlive the page (`fetch`'s `keepalive`). */
  readonly keepalive: boolean;
}

/** Optional failure injections for layout endpoints. */
export type LayoutEndpoint =
  | 'list'
  | 'get'
  | 'create'
  | 'update'
  | 'rename'
  | 'duplicate'
  | 'delete';

function json(status: number, body: unknown, type = 'application/json'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
}

function toSummary(layout: Layout): LayoutSummary {
  return {
    id: layout.id,
    name: layout.name,
    revision: layout.revision,
    createdAt: layout.createdAt,
    updatedAt: layout.updatedAt,
    chartCount: layout.charts.length,
  };
}

function defaultCopyName(name: string): string {
  const suffix = ' copy';
  const maxPrefix = 48 - suffix.length;
  const trimmed = name.trim();
  const prefix = trimmed.length > maxPrefix ? trimmed.slice(0, maxPrefix).trimEnd() : trimmed;
  return prefix.length > 0 ? `${prefix}${suffix}` : 'Copy';
}

function compareLayouts(a: Layout, b: Layout): number {
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
  if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The shell's fake server, signed in, with `GET /api/market/candles` answered by hand, in-memory
 * `/api/layouts` routes with revision checks, and every market's drawings an empty set.
 */
export class ChartServer extends FakeServer {
  readonly candleRequests: CandleRequest[] = [];
  readonly #answered = new Set<CandleRequest>();
  layouts: Layout[] = [];
  readonly layoutPuts: LayoutPutRecord[] = [];
  failLayouts: Partial<Record<LayoutEndpoint, ErrorCode>> = {};
  /** A layout's `PUT` waits for this, while set, before it is answered. */
  layoutPutsHeld: Promise<void> | undefined;
  /** Every `PATCH /settings` body, in order; each is kept and answered with the document. */
  readonly settingsPatches: Record<string, unknown>[] = [];
  /** A `PATCH /settings` waits for this, while set, before it is answered. */
  settingsHeld: Promise<void> | undefined;
  #settingsRevision = 1;
  #nextLayoutId = 0;
  #layoutNow = 1_700_000_000_000;
  /** The shell's routes, read before this class puts its own `fetch` over them. */
  readonly #shell: typeof fetch = (this as FakeServer).fetch;

  constructor() {
    super();
    this.password = 'a long test passphrase';
    this.signedIn = true;
  }

  /** Simulates another tab or device updating layout `id` and advancing its revision. */
  writeLayoutElsewhere(id: string, mutate: (current: Layout) => Layout): Layout {
    const index = this.layouts.findIndex((each) => each.id === id);
    if (index === -1) throw new Error(`No layout with id ${id}.`);
    const current = this.layouts[index] as Layout;
    this.#layoutNow += 1_000;
    const mutated = mutate(current);
    const updated: Layout = {
      ...mutated,
      id: current.id,
      revision: current.revision + 1,
      updatedAt: Math.max(this.#layoutNow, current.updatedAt),
    };
    this.layouts = this.layouts.map((each) => (each.id === id ? updated : each));
    return updated;
  }

  #layoutResponse(
    method: string,
    pathname: string,
    rawBody: string | undefined,
    keepalive: boolean,
  ): Response {
    const problem = (code: ErrorCode, extra: Record<string, unknown> = {}) => {
      const p = problemOf(code, extra);
      return json(p.status, p, 'application/problem+json');
    };
    const parts = pathname.split('/').filter(Boolean); // ['api', 'layouts', id?, action?]
    const id = parts[2];
    const action = parts[3];

    if (method === 'GET' && id === undefined) {
      if (this.failLayouts.list !== undefined) return problem(this.failLayouts.list);
      return json(200, [...this.layouts].sort(compareLayouts).map(toSummary));
    }
    if (method === 'POST' && id === undefined) {
      if (this.failLayouts.create !== undefined) return problem(this.failLayouts.create);
      const parsed = CreateLayoutBody.safeParse(JSON.parse(rawBody ?? '{}'));
      if (!parsed.success) return problem('invalid_request');
      this.#nextLayoutId += 1;
      this.#layoutNow += 1_000;
      const created: Layout = {
        ...(parsed.data as unknown as Omit<Layout, 'id' | 'revision' | 'createdAt' | 'updatedAt'>),
        id: `layout-${this.#nextLayoutId}`,
        revision: 0,
        createdAt: this.#layoutNow,
        updatedAt: this.#layoutNow,
      };
      this.layouts = [...this.layouts, created];
      return json(201, created);
    }
    if (id === undefined) return problem('not_found');

    if (method === 'GET' && action === undefined) {
      if (this.failLayouts.get !== undefined) return problem(this.failLayouts.get);
      const found = this.layouts.find((each) => each.id === id);
      return found === undefined ? problem('not_found') : json(200, found);
    }
    if (method === 'PUT' && action === undefined) {
      const parsed = UpdateLayoutBody.safeParse(JSON.parse(rawBody ?? '{}'));
      if (!parsed.success) return problem('invalid_request');
      this.layoutPuts.push({ id, body: parsed.data, keepalive });
      if (this.failLayouts.update !== undefined) return problem(this.failLayouts.update);
      const current = this.layouts.find((each) => each.id === id);
      if (current === undefined) return problem('not_found');
      if (current.revision !== parsed.data.revision) {
        return problem('revision_conflict', { revision: current.revision });
      }
      this.#layoutNow += 1_000;
      const { revision: _rev, ...rest } = parsed.data;
      const saved: Layout = {
        ...rest,
        id: current.id,
        name: current.name,
        revision: current.revision + 1,
        createdAt: current.createdAt,
        updatedAt: Math.max(this.#layoutNow, current.updatedAt),
      };
      this.layouts = this.layouts.map((each) => (each.id === id ? saved : each));
      return json(200, saved);
    }
    if (method === 'PATCH' && action === undefined) {
      if (this.failLayouts.rename !== undefined) return problem(this.failLayouts.rename);
      const parsed = RenameLayoutBody.safeParse(JSON.parse(rawBody ?? '{}'));
      if (!parsed.success) return problem('invalid_request');
      const current = this.layouts.find((each) => each.id === id);
      if (current === undefined) return problem('not_found');
      this.#layoutNow += 1_000;
      const saved: Layout = {
        ...current,
        name: parsed.data.name,
        revision: current.revision + 1,
        updatedAt: Math.max(this.#layoutNow, current.updatedAt),
      };
      this.layouts = this.layouts.map((each) => (each.id === id ? saved : each));
      return json(200, toSummary(saved));
    }
    if (method === 'POST' && action === 'duplicate') {
      if (this.failLayouts.duplicate !== undefined) return problem(this.failLayouts.duplicate);
      const parsed = DuplicateLayoutBody.safeParse(JSON.parse(rawBody ?? '{}'));
      if (!parsed.success) return problem('invalid_request');
      const current = this.layouts.find((each) => each.id === id);
      if (current === undefined) return problem('not_found');
      this.#nextLayoutId += 1;
      this.#layoutNow += 1_000;
      const copy: Layout = {
        ...current,
        id: `layout-${this.#nextLayoutId}`,
        name: parsed.data.name ?? defaultCopyName(current.name),
        revision: 0,
        createdAt: this.#layoutNow,
        updatedAt: this.#layoutNow,
      };
      this.layouts = [...this.layouts, copy];
      return json(201, copy);
    }
    if (method === 'DELETE' && action === undefined) {
      if (this.failLayouts.delete !== undefined) return problem(this.failLayouts.delete);
      const current = this.layouts.find((each) => each.id === id);
      if (current === undefined) return problem('not_found');
      this.layouts = this.layouts.filter((each) => each.id !== id);
      return new Response(null, { status: 204 });
    }
    return problem('not_found');
  }

  override readonly fetch: typeof fetch = (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    if (url.pathname === '/api/layouts' || url.pathname.startsWith('/api/layouts/')) {
      this.calls.push(`${method} ${url.pathname}`);
      if (this.offline) return Promise.reject(new TypeError('Failed to fetch'));
      const response = this.#layoutResponse(
        method,
        url.pathname,
        typeof init?.body === 'string' ? init.body : undefined,
        init?.keepalive === true,
      );
      const held = method === 'PUT' ? this.layoutPutsHeld : undefined;
      return held === undefined ? Promise.resolve(response) : held.then(() => response);
    }
    if (url.pathname === '/api/settings' && method === 'PATCH') {
      // A choice made on the chart (its time zone) is written as the Settings page writes one.
      this.calls.push(`PATCH ${url.pathname}`);
      const patch = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      this.settingsPatches.push(patch);
      const next: Record<string, unknown> = { ...this.settings };
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete next[key];
        else next[key] = value;
      }
      this.settings = next;
      this.#settingsRevision += 1;
      const answer = json(200, { revision: this.#settingsRevision, settings: this.settings });
      return (this.settingsHeld ?? Promise.resolve()).then(() => answer);
    }
    if (url.pathname === '/api/drawings' && method === 'GET') {
      // The chart's drawings (W-07): a market nobody drew on has an empty set, as on the server.
      this.calls.push(`GET ${url.pathname}`);
      const market = {
        source: url.searchParams.get('source'),
        symbol: url.searchParams.get('symbol'),
      };
      return Promise.resolve(json(200, { market, revision: 0, drawings: [] }));
    }
    if (url.pathname !== '/api/market/candles') return this.#shell(input, init);
    this.calls.push(`GET ${url.pathname}`);
    if (this.offline) return Promise.reject(new TypeError('Failed to fetch'));
    return new Promise<Response>((resolve, reject) => {
      let aborted = false;
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('The request was cancelled.', 'AbortError'));
      });
      const request: CandleRequest = {
        query: Object.fromEntries(url.searchParams),
        aborted: () => aborted,
        answer: (page) => {
          this.#answered.add(request);
          resolve(json(200, page));
        },
        fail: (code, detail) => {
          this.#answered.add(request);
          const problem = problemOf(code, detail === undefined ? {} : { detail });
          resolve(json(problem.status, problem, 'application/problem+json'));
        },
      };
      this.candleRequests.push(request);
    });
  };

  /** The requests not yet answered nor given up on, oldest first. */
  waiting(): CandleRequest[] {
    return this.candleRequests.filter(
      (request) => !this.#answered.has(request) && !request.aborted(),
    );
  }

  /** The one request waiting; fails without exactly one. */
  only(): CandleRequest {
    const waiting = this.waiting();
    if (waiting.length !== 1) throw new Error(`${waiting.length} candle requests wait.`);
    return waiting[0] as CandleRequest;
  }
}

/** The page's seams over test engines, and the engines made. */
function chartSeams(
  clock: { now: number },
  timers: FakeTimers,
): {
  readonly seams: ChartSeams;
  readonly engines: ChartEngine[];
  readonly options: ChartOptions[];
} {
  const engines: ChartEngine[] = [];
  const options: ChartOptions[] = [];
  return {
    engines,
    options,
    seams: {
      createChart: (_host: HTMLElement, made: ChartOptions) => {
        const engine = testEngine({
          palette: made.palette,
          ...(made.text === undefined ? {} : { text: made.text }),
        });
        engines.push(engine);
        options.push(made);
        return engine;
      },
      now: () => clock.now,
      timer: timers.timer,
    },
  };
}

/**
 * Lets the page run until `done` holds: the page's code arrives by a dynamic import, which takes
 * real time the first time, so a few rounds of `settle` are not always enough.
 */
async function until(done: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('The page never got there.');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  await settle();
}

/** What `renderChart` sets up besides the page. */
export interface ChartRigOptions {
  /** Readies the server before the page asks it anything (its settings). */
  readonly server?: (server: ChartServer) => void;
  /** What the page shows once it is there. Default: a chart. */
  readonly ready?: (engines: readonly ChartEngine[]) => boolean;
}

/** The chart page at `path` over a signed-in `ChartServer`, its open socket and its clock. */
export async function renderChart(path: string, options: ChartRigOptions = {}) {
  const server = new ChartServer();
  options.server?.(server);
  const timers = new FakeTimers();
  const clock = { now: START + 10 * HOUR };
  const { seams, engines, options: made } = chartSeams(clock, timers);
  const app = renderApp({ server, path, features: [chartFeature(seams)], timers });
  const ready = options.ready ?? ((made) => made.length > 0);
  await until(() => ready(engines) && FakeWebSocket.made.length > 0);
  const socket = FakeWebSocket.last();
  await act(async () => socket.open());
  const engine = (): ChartEngine => {
    const made = engines.at(-1);
    if (made === undefined) throw new Error('No chart was made.');
    return made;
  };
  return { ...app, server, timers, clock, socket, engines, engine, options: made };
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
