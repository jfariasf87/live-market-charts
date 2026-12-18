// End-to-end tests for the Pine editor feature (F-04 / W-06) over the shell's FakeServer and the
// real PineTS adapter in this thread (`features/pine-runtime/testing.ts`):
// - library CRUD: list, create (with template), open, rename, duplicate, delete (confirmed);
// - live diagnostics in the editor and problems list, clicking a problem moves the cursor there;
// - unsaved drafts: marked, survive opening another script and reloading the page, saved by Save
//   button and Ctrl+S, refused saves keep the draft and display the reason;
// - Add to chart places the script on the active chart; libraries are refused with their reason;
// - Strategy report runs on candles served by the fake server and lists summary & trades;
// - Navigation entry ("Pine") opens the page; empty library, loading, and error states show.
import { EditorView } from '@codemirror/view';
import type { Candle } from '@md/protocol/base';
import type { ErrorCode } from '@md/protocol/errors';
import { DEFAULT_LAYOUT_LINKING, DEFAULT_TIME_SYNC, type Layout } from '@md/protocol/layout';
import type { Script, ScriptType } from '@md/protocol/pine';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  button,
  byLabel,
  byText,
  cleanup,
  click,
  FakeServer,
  FakeTimers,
  FakeWebSocket,
  hasText,
  problemOf,
  renderApp,
  settle,
  submit,
  type,
  viewport,
} from '../../app/testing.tsx';
import { feature as aboutFeature } from '../about/feature.tsx';
import { openMenu, pageOf } from '../chart/testing.tsx';
import { createChartConfig } from '../layout/grid.ts';
import { testEngine } from '../pine-runtime/testing.ts';
import type { PineEditorSeams } from './api.ts';
import { pineEditorFeature } from './feature.tsx';

vi.setConfig({ testTimeout: 60_000 });

const START_MS = 1_700_000_000_000;
const HOUR_MS = 3_600_000;

function json(status: number, body: unknown, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': contentType },
  });
}

function detectKind(source: string, fallback: ScriptType): ScriptType {
  if (/^\s*strategy\s*\(/m.test(source)) return 'strategy';
  if (/^\s*library\s*\(/m.test(source)) return 'library';
  if (/^\s*indicator\s*\(/m.test(source)) return 'indicator';
  return fallback;
}

/** Generates deterministic oscillating candles so a crossover strategy opens and closes trades. */
function waveCandles(count: number): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const wave = Math.sin(index / 4) * 15;
    const prevWave = Math.sin((index - 1) / 4) * 15;
    const open = 100 + prevWave;
    const close = 100 + wave;
    const high = Math.max(open, close) + 2;
    const low = Math.min(open, close) - 2;
    return {
      openTime: START_MS + index * HOUR_MS,
      closeTime: START_MS + (index + 1) * HOUR_MS - 1,
      open,
      high,
      low,
      close,
      volume: 100,
    };
  });
}

const INDICATOR_SOURCE = [
  '//@version=6',
  'indicator("Alpha", overlay = true)',
  'plot(close, "Close")',
  '',
].join('\n');

const STRATEGY_SOURCE = [
  '//@version=6',
  'strategy("Wave Cross", overlay = true)',
  'fast = ta.sma(close, 3)',
  'slow = ta.sma(close, 8)',
  'if ta.crossover(fast, slow)',
  '    strategy.entry("Long", strategy.long)',
  'if ta.crossunder(fast, slow)',
  '    strategy.close("Long")',
  'plot(fast, "Fast")',
  'plot(slow, "Slow")',
  '',
].join('\n');

const LIBRARY_SOURCE = [
  '//@version=6',
  'library("MathHelpers")',
  '',
  'export twice(float x) =>',
  '    x * 2',
  '',
].join('\n');

function makeScript(id: string, name: string, kind: ScriptType, source: string): Script {
  return {
    id,
    name,
    kind,
    source,
    createdAt: START_MS,
    updatedAt: START_MS,
    revision: 0,
  };
}

function defaultLayout(): Layout {
  const chart = createChartConfig('c1', {
    market: { source: 'binance', symbol: 'BTCUSDT' },
    timeframe: '1h',
    chartType: 'candles',
  });
  return {
    id: 'layout-1',
    name: 'Default',
    revision: 0,
    createdAt: START_MS,
    updatedAt: START_MS,
    grid: { columns: [[chart.id]] },
    charts: [chart],
    linking: { ...DEFAULT_LAYOUT_LINKING },
    timeSync: { ...DEFAULT_TIME_SYNC },
    autosave: true,
  };
}

/** FakeServer extended with `/api/scripts*`, `/api/layouts*`, and `/api/market/candles`. */
class PineEditorServer extends FakeServer {
  scripts: Script[] = [
    makeScript('s-alpha', 'Alpha Indicator', 'indicator', INDICATOR_SOURCE),
    makeScript('s-strat', 'Wave Strategy', 'strategy', STRATEGY_SOURCE),
    makeScript('s-lib', 'Math Helpers', 'library', LIBRARY_SOURCE),
  ];
  layouts: Layout[] = [defaultLayout()];
  candles: Candle[] = waveCandles(80);
  listFail: ErrorCode | null = null;
  listHold: Promise<void> | null = null;
  saveFail: ErrorCode | null = null;
  /** While set, a save waits for it before answering. */
  saveHold: Promise<void> | null = null;
  /** Every `PATCH /api/scripts/:id` that reached the server. */
  saves = 0;
  candlesFail: ErrorCode | null = null;

  #seq = 1;
  readonly #shell: typeof fetch = (this as FakeServer).fetch;

  constructor() {
    super();
    this.password = 'secret-passphrase';
    this.signedIn = true;
  }

  #nextId(prefix: string): string {
    const id = `${prefix}-${this.#seq}`;
    this.#seq += 1;
    return id;
  }

  override readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const path = url.pathname;
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};

    if (
      !path.startsWith('/api/scripts') &&
      !path.startsWith('/api/layouts') &&
      path !== '/api/market/candles'
    ) {
      return this.#shell(input, init);
    }

    this.calls.push(`${method} ${path}`);
    if (this.offline) throw new TypeError('Failed to fetch');

    // Market candles
    if (method === 'GET' && path === '/api/market/candles') {
      if (this.candlesFail !== null) {
        const problem = problemOf(this.candlesFail);
        return json(problem.status, problem, 'application/problem+json');
      }
      const limit = Number(url.searchParams.get('limit') ?? '500');
      const slice = this.candles.slice(-limit);
      return json(200, pageOf(slice, true));
    }

    // Layouts
    if (method === 'GET' && path === '/api/layouts') {
      return json(
        200,
        this.layouts.map((layout) => ({
          id: layout.id,
          name: layout.name,
          revision: layout.revision,
          createdAt: layout.createdAt,
          updatedAt: layout.updatedAt,
          chartCount: layout.charts.length,
        })),
      );
    }
    if (method === 'POST' && path === '/api/layouts') {
      const created: Layout = {
        ...(body as Omit<Layout, 'id' | 'revision' | 'createdAt' | 'updatedAt'>),
        id: this.#nextId('layout'),
        revision: 0,
        createdAt: START_MS,
        updatedAt: START_MS,
      };
      this.layouts.push(created);
      return json(200, created);
    }
    const layoutMatch = /^\/api\/layouts\/([^/]+)$/.exec(path);
    if (layoutMatch !== null) {
      const id = decodeURIComponent(layoutMatch[1] ?? '');
      const index = this.layouts.findIndex((item) => item.id === id);
      if (index === -1) return json(404, problemOf('not_found'), 'application/problem+json');
      const current = this.layouts[index] as Layout;
      if (method === 'GET') return json(200, current);
      if (method === 'PUT') {
        const { revision: _rev, ...rest } = body;
        const updated: Layout = {
          ...current,
          ...(rest as Partial<Layout>),
          revision: current.revision + 1,
          updatedAt: current.updatedAt + 1_000,
        };
        this.layouts[index] = updated;
        return json(200, updated);
      }
    }

    // Scripts
    if (method === 'GET' && path === '/api/scripts') {
      if (this.listHold !== null) await this.listHold;
      if (this.listFail !== null) {
        const problem = problemOf(this.listFail);
        return json(problem.status, problem, 'application/problem+json');
      }
      return json(200, {
        scripts: this.scripts.map(({ source: _src, ...summary }) => summary),
      });
    }
    if (method === 'POST' && path === '/api/scripts') {
      const source = String(body.source ?? '');
      const created = makeScript(
        this.#nextId('script'),
        String(body.name ?? 'Untitled'),
        detectKind(source, 'indicator'),
        source,
      );
      this.scripts.push(created);
      return json(200, created);
    }
    const dupMatch = /^\/api\/scripts\/([^/]+)\/duplicate$/.exec(path);
    if (method === 'POST' && dupMatch !== null) {
      const id = decodeURIComponent(dupMatch[1] ?? '');
      const orig = this.scripts.find((s) => s.id === id);
      if (orig === undefined) return json(404, problemOf('not_found'), 'application/problem+json');
      const copy = makeScript(
        this.#nextId('script'),
        typeof body.name === 'string' ? body.name : `${orig.name} copy`,
        orig.kind,
        orig.source,
      );
      this.scripts.push(copy);
      return json(200, copy);
    }
    const scriptMatch = /^\/api\/scripts\/([^/]+)$/.exec(path);
    if (scriptMatch !== null) {
      const id = decodeURIComponent(scriptMatch[1] ?? '');
      const index = this.scripts.findIndex((s) => s.id === id);
      if (index === -1) return json(404, problemOf('not_found'), 'application/problem+json');
      const current = this.scripts[index] as Script;
      if (method === 'GET') return json(200, current);
      if (method === 'PATCH') {
        this.saves += 1;
        if (this.saveHold !== null) await this.saveHold;
        // As the server does: a save based on another revision is refused.
        if (this.saveFail === null && body.revision !== current.revision) {
          const problem = problemOf('revision_conflict', { revision: current.revision });
          return json(problem.status, problem, 'application/problem+json');
        }
        if (this.saveFail !== null) {
          const extra =
            this.saveFail === 'revision_conflict' ? { revision: current.revision + 5 } : {};
          const problem = problemOf(this.saveFail, extra);
          return json(problem.status, problem, 'application/problem+json');
        }
        const nextSource = typeof body.source === 'string' ? body.source : current.source;
        const nextName = typeof body.name === 'string' ? body.name : current.name;
        const updated: Script = {
          ...current,
          name: nextName,
          source: nextSource,
          kind: detectKind(nextSource, current.kind),
          revision: current.revision + 1,
          updatedAt: current.updatedAt + 1_000,
        };
        this.scripts[index] = updated;
        return json(200, updated);
      }
      if (method === 'DELETE') {
        this.scripts.splice(index, 1);
        return new Response(null, { status: 204 });
      }
    }

    return json(404, problemOf('not_found'), 'application/problem+json');
  };
}

async function until(predicate: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Timed out waiting for condition.');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  await settle();
}

function getEditorView(): EditorView {
  const host = document.querySelector('[data-testid="pine-code-editor"] .cm-editor');
  if (!(host instanceof HTMLElement)) throw new Error('No CodeMirror editor mounted.');
  const view = EditorView.findFromDOM(host);
  if (view === null) throw new Error('No EditorView attached to DOM.');
  return view;
}

async function replaceEditorText(text: string): Promise<void> {
  const view = getEditorView();
  await act(async () => {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
    });
  });
  await settle();
}

async function renderPineEditor(
  server: PineEditorServer,
  options: { readonly path?: string; readonly storage?: Storage } = {},
) {
  const pine = await testEngine();
  const timers = new FakeTimers();
  timers.now = START_MS + 100 * HOUR_MS;

  const seams: PineEditorSeams = {
    engine: () => pine.engine,
    now: () => timers.now,
    timer: timers.timer,
    lintDelayMs: 10,
    ...(options.storage === undefined ? {} : { storage: options.storage }),
  };

  const app = renderApp({
    server,
    path: options.path ?? '/pine',
    features: [aboutFeature, pineEditorFeature(seams)],
    timers,
  });
  return { ...app, server, pine, timers, seams };
}

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  localStorage.clear();
});

afterEach(cleanup);

describe('Pine editor page', () => {
  it('navigates from the Pine navigation entry and shows loading, empty, and error states', async () => {
    const server = new PineEditorServer();
    server.scripts = [];
    let releaseList = () => {};
    server.listHold = new Promise<void>((resolve) => {
      releaseList = resolve;
    });

    await renderPineEditor(server, { path: '/about' });
    await until(() => document.querySelector('nav a') !== null);

    const navLink = [...document.querySelectorAll('nav a')].find(
      (link) => link.textContent?.trim() === 'Pine',
    );
    expect(navLink).toBeDefined();
    await click(navLink as HTMLElement);
    await until(() => document.querySelector('[aria-label="Loading script library"]') !== null);

    // Release list -> empty library state shows.
    releaseList();
    server.listHold = null;
    await until(() => hasText('No scripts yet'));
    expect(hasText('No script open')).toBe(true);

    // Error state on failed list load + retry recovery.
    cleanup();
    const failingServer = new PineEditorServer();
    failingServer.listFail = 'storage_unavailable';
    await renderPineEditor(failingServer);
    await until(() => hasText('Could not load scripts'));

    failingServer.listFail = null;
    const retryButtons = [...document.querySelectorAll('button')].filter(
      (btn) => btn.textContent?.trim() === 'Try again',
    );
    expect(retryButtons.length).toBeGreaterThan(0);
    await click(retryButtons[0] as HTMLElement);
    await until(() => hasText('Alpha Indicator'));
  });

  it('lists scripts and creates, opens, renames, duplicates, and deletes a script', async () => {
    const server = new PineEditorServer();
    await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);

    expect(hasText('Alpha Indicator')).toBe(true);
    expect(hasText('Wave Strategy')).toBe(true);
    expect(hasText('Math Helpers')).toBe(true);

    // Create a new indicator script from template.
    await click(button('New script'));
    await settle();
    await type(byLabel('Script name'), 'Custom Signal');
    await submit(byLabel('Script name'));
    await until(() => document.querySelector('h1')?.textContent?.trim() === 'Custom Signal');
    expect(getEditorView().state.doc.toString()).toContain('indicator("Custom Signal"');

    // Open another script.
    await click(byText('Math Helpers'));
    await until(() => document.querySelector('h1')?.textContent?.trim() === 'Math Helpers');
    expect(getEditorView().state.doc.toString()).toContain('library("MathHelpers")');

    // Rename Custom Signal via its library row menu.
    await openMenu(button('Actions for Custom Signal'));
    await click(byText('Rename'));
    await settle();
    await type(byLabel('New name'), 'Renamed Signal');
    await submit(byLabel('New name'));
    await until(() => hasText('Renamed Signal'));
    expect(server.scripts.some((s) => s.name === 'Renamed Signal')).toBe(true);

    // Duplicate Renamed Signal.
    await openMenu(button('Actions for Renamed Signal'));
    await click(byText('Duplicate'));
    await until(() => document.querySelector('h1')?.textContent?.trim() === 'Renamed Signal copy');
    expect(server.scripts.some((s) => s.name === 'Renamed Signal copy')).toBe(true);

    // Delete Renamed Signal copy with confirmation.
    await openMenu(button('Actions for Renamed Signal copy'));
    await click(byText('Delete'));
    await settle();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    await click(button('Delete', dialog as HTMLElement));
    await until(() => !server.scripts.some((s) => s.name === 'Renamed Signal copy'));
  });

  it('shows diagnostics when typing a mistake and moves the cursor when choosing a problem', async () => {
    const server = new PineEditorServer();
    await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);

    // Introduce an unsupported function call on line 3.
    const broken = [
      '//@version=6',
      'indicator("Alpha", overlay = true)',
      'x = ta.nosuchfunc(close)',
      'plot(x)',
      '',
    ].join('\n');
    await replaceEditorText(broken);

    await until(() => document.querySelector('[aria-label="Problems list"] button') !== null);
    const problemBtn = document.querySelector('[aria-label="Problems list"] button');
    expect(problemBtn).not.toBeNull();
    expect(problemBtn?.textContent).toContain('Line 3');

    // Put cursor at line 1 first, then click the problem row -> cursor jumps to line 3.
    const view = getEditorView();
    await act(async () => {
      view.dispatch({ selection: { anchor: 0, head: 0 } });
    });
    await settle();
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(1);

    await click(problemBtn as HTMLElement);
    await settle();
    const afterLine = view.state.doc.lineAt(view.state.selection.main.head).number;
    expect(afterLine).toBe(3);
    expect(document.querySelector('[data-testid="editor-cursor"]')?.textContent).toContain('Ln 3');
  });

  it('marks unsaved drafts, preserves them across script switches and reloads, saves via button and Ctrl+S, and keeps draft on refused save', async () => {
    const server = new PineEditorServer();
    const app1 = await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);
    expect(document.querySelector('h1')?.textContent?.trim()).toBe('Alpha Indicator');

    // Edit Alpha Indicator -> marked Unsaved.
    const draft1 = '//@version=6\nindicator("Alpha", overlay = true)\nplot(open, "Open")\n';
    await replaceEditorText(draft1);
    await until(() => hasText(/^Unsaved/));

    // Switch to Math Helpers and back -> draft survives.
    await click(byText('Math Helpers'));
    await until(() => document.querySelector('h1')?.textContent?.trim() === 'Math Helpers');
    await click(byText('Alpha Indicator'));
    await until(() => document.querySelector('h1')?.textContent?.trim() === 'Alpha Indicator');
    expect(getEditorView().state.doc.toString()).toBe(draft1);
    expect(hasText(/^Unsaved/)).toBe(true);

    // Reload the page (unmount and mount fresh over the same localStorage) -> draft survives.
    app1.unmount();
    await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);
    expect(document.querySelector('h1')?.textContent?.trim()).toBe('Alpha Indicator');
    expect(getEditorView().state.doc.toString()).toBe(draft1);
    expect(hasText(/^Unsaved/)).toBe(true);

    // Refused save (409 conflict) keeps the draft and shows the reason.
    server.saveFail = 'revision_conflict';
    await click(button('Save'));
    await until(() => hasText(/updated elsewhere/i));
    expect(getEditorView().state.doc.toString()).toBe(draft1);
    expect(hasText(/^Unsaved/)).toBe(true);

    // Allow save -> Save button persists it and clears Unsaved.
    server.saveFail = null;
    await click(button('Save'));
    await until(() => !hasText(/^Unsaved/));
    expect(server.scripts.find((s) => s.id === 's-alpha')?.source).toBe(draft1);

    // Edit again and save via Ctrl+S.
    const draft2 = '//@version=6\nindicator("Alpha", overlay = true)\nplot(high, "High")\n';
    await replaceEditorText(draft2);
    await until(() => hasText(/^Unsaved/));

    await act(async () => {
      globalThis.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    await until(() => !hasText(/^Unsaved/));
    expect(server.scripts.find((s) => s.id === 's-alpha')?.source).toBe(draft2);
  });

  it('adds an indicator to the active chart and refuses a library with its reason', async () => {
    const server = new PineEditorServer();
    await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);

    // Wait for layout session to load so Add to chart becomes enabled.
    await until(() => !button('Add to chart').disabled);
    await click(button('Add to chart'));
    await until(() => hasText(/Added “Alpha Indicator” to Binance · BTCUSDT/));

    const savedChart = server.layouts[0]?.charts[0];
    expect(savedChart?.pineInstances).toHaveLength(1);
    expect(savedChart?.pineInstances[0]).toMatchObject({
      name: 'Alpha Indicator',
      script: { kind: 'library', id: 's-alpha' },
    });

    // Switch to Math Helpers (library) -> Add to chart is disabled and explains why.
    await click(byText('Math Helpers'));
    await until(() => document.querySelector('h1')?.textContent?.trim() === 'Math Helpers');
    expect(button('Add to chart').disabled).toBe(true);
    expect(hasText(/Libraries cannot be added to a chart/)).toBe(true);
  });

  it('runs a strategy report on fake-server candles and lists summary and trades', async () => {
    const server = new PineEditorServer();
    await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);

    // Open Wave Strategy and switch to the Report tab.
    await click(byText('Wave Strategy'));
    await until(() => document.querySelector('h1')?.textContent?.trim() === 'Wave Strategy');
    await until(() => document.querySelector('[role="tab"]:nth-child(2)') !== null);
    await click(document.querySelector('[role="tab"]:nth-child(2)') as HTMLElement);

    // Wait for strategy report run on the 80 oscillating candles.
    await until(() => hasText('Net profit') && hasText(/^Trades \(\d+\)$/));
    expect(hasText('Win rate')).toBe(true);
    expect(hasText('Profit factor')).toBe(true);
    expect(hasText('Max drawdown')).toBe(true);
    expect(hasText('Final equity')).toBe(true);
    expect(hasText('#1')).toBe(true);
    expect(hasText('Long')).toBe(true);
    // No equity curve and no logs tab (`docs/pine-ts.md` §5).
    expect(hasText('Logs')).toBe(false);
  });

  it('shows a strategy runtime error in the problems list', async () => {
    const server = new PineEditorServer();
    server.scripts = [
      makeScript(
        's-boom',
        'Failing Strategy',
        'strategy',
        [
          '//@version=6',
          'strategy("Failing Strategy", overlay = true)',
          'if bar_index == 5',
          '    runtime.error("Stop now")',
          'plot(close)',
          '',
        ].join('\n'),
      ),
    ];
    await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);

    // Wait for the auto-run strategy runtime error to surface in the Problems list.
    await until(() => hasText(/Stop now/));
    expect(document.querySelector('[aria-label="Problems list"] button')?.textContent).toContain(
      'Stop now',
    );
  });

  it('saves nothing for a clean script, saves from inside the editor, and discards a draft', async () => {
    const server = new PineEditorServer();
    const app1 = await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);
    const ctrlS = async (target: EventTarget): Promise<void> => {
      await act(async () => {
        target.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 's',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await settle();
    };

    // Nothing to save: no request.
    await ctrlS(getEditorView().contentDOM);
    expect(server.saves).toBe(0);

    // Ctrl+S typed in the editor reaches the page's shortcut and saves.
    const saved = '//@version=6\nindicator("Alpha", overlay = true)\nplot(low, "Low")\n';
    await replaceEditorText(saved);
    await until(() => hasText(/^Unsaved/));
    await ctrlS(getEditorView().contentDOM);
    await until(() => !hasText(/^Unsaved/));
    expect(server.saves).toBe(1);
    expect(server.scripts.find((s) => s.id === 's-alpha')?.source).toBe(saved);

    // Discard returns to the saved text, and the draft is gone after a reload too.
    await replaceEditorText('//@version=6\nindicator("Alpha", overlay = true)\nplot(hl2)\n');
    await until(() => hasText(/^Unsaved/));
    await click(button('Discard'));
    await until(() => !hasText(/^Unsaved/));
    expect(getEditorView().state.doc.toString()).toBe(saved);
    app1.unmount();
    await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);
    expect(getEditorView().state.doc.toString()).toBe(saved);
    expect(hasText(/^Unsaved/)).toBe(false);
  });

  it('keeps what was typed while a save was on its way', async () => {
    const server = new PineEditorServer();
    await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);
    const first = '//@version=6\nindicator("Alpha", overlay = true)\nplot(open, "Open")\n';
    const second = '//@version=6\nindicator("Alpha", overlay = true)\nplot(open + 1, "Next")\n';
    await replaceEditorText(first);
    await until(() => hasText(/^Unsaved/));

    let release = (): void => {};
    server.saveHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await click(button('Save'));
    await until(() => server.saves === 1);
    await replaceEditorText(second);
    server.saveHold = null;
    release();
    await until(() => server.scripts.find((s) => s.id === 's-alpha')?.revision === 1);
    for (let i = 0; i < 5; i += 1) await settle();

    expect(server.scripts.find((s) => s.id === 's-alpha')?.source).toBe(first);
    expect(getEditorView().state.doc.toString()).toBe(second);
    expect(hasText(/^Unsaved/)).toBe(true);
  });

  it('drops its run after a report, and says when there are no candles or the run fails', async () => {
    const server = new PineEditorServer();
    const { pine } = await renderPineEditor(server);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);
    const openReport = async (): Promise<void> => {
      // The page reopens the script last open on this device, which may be this one already.
      if (document.querySelector('h1')?.textContent?.trim() !== 'Wave Strategy') {
        await click(byText('Wave Strategy'));
      }
      await until(() => document.querySelector('h1')?.textContent?.trim() === 'Wave Strategy');
      await until(() => document.querySelector('[role="tab"]:nth-child(2)') !== null);
      await click(document.querySelector('[role="tab"]:nth-child(2)') as HTMLElement);
    };

    // Each run's feed and instance are dropped once the report is read.
    await openReport();
    await until(() => hasText('Net profit'));
    await until(
      () =>
        pine.count('createInstance') > 0 &&
        pine.count('dropInstance') === pine.count('createInstance') &&
        pine.count('dropFeed') === pine.count('createFeed'),
    );
    cleanup();

    // A market with no candles has no report, and says so.
    const empty = new PineEditorServer();
    empty.candles = [];
    await renderPineEditor(empty);
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);
    await openReport();
    await until(() => hasText('No market candles were returned for this market and timeframe.'));
    cleanup();

    // A run the engine gives up on says why.
    const failing = await renderPineEditor(new PineEditorServer());
    failing.pine.answerSource(STRATEGY_SOURCE, {
      kind: 'failed',
      failure: { code: 'trap', message: 'the engine failed' },
    });
    await until(() => document.querySelector('[data-testid="pine-code-editor"]') !== null);
    await openReport();
    await until(() => hasText('The Pine engine stopped unexpectedly while running this strategy.'));
  });
});
