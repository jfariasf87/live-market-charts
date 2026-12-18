// Ported from DegenView src/host/pine/chart/tests.rs (GPL-3.0-only); the rest is ours.
// The chart-run rules on the real PineTS adapter, in this thread: history and live bars, a bar's
// close,
// restarts, hidden scripts, styles, visible ranges, other markets, price-based bars, a phone's cap,
// each script's problem and its recovery, busy runs (only the ones the person waits for, never a
// live tick's) and the latest request winning.

import { testEngine as chartTestEngine, paintAll } from '@md/chart/testing';
import type { CandleFetcher, LatestCandlesRequest } from '@md/pine-bridge/data';
import type { Candle } from '@md/protocol/base';
import type { ChartStyle, ChartType, PineInstanceConfig } from '@md/protocol/layout';
import { CHART_THEME_DARK, CHART_THEME_LIGHT } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { FakeTimers } from '../../app/testing.tsx';
import { ChartBarsTap, constructedBars } from './bars.ts';
import { ChartPineRuntime, type InstanceStatus, type RunContext } from './runtime.ts';
import {
  block,
  FakePineChart,
  flush,
  HOUR,
  hourly,
  instance,
  PLAIN,
  testEngine,
  testTap,
} from './testing.ts';

const CONTEXT: RunContext = {
  market: { source: 'binance', symbol: 'BTCUSDT' },
  chartType: 'candles',
  style: {},
  theme: CHART_THEME_DARK,
  takesIndicators: true,
  cap: null,
};

/** A chart's runs over the real engine; the clock is the timers'. */
async function rig(options: { candles?: CandleFetcher; context?: Partial<RunContext> } = {}) {
  const test = await testEngine(options.candles);
  const chart = new FakePineChart();
  const tap = testTap();
  const timers = new FakeTimers();
  timers.now = 40 * HOUR;
  let statuses: ReadonlyMap<string, InstanceStatus> = new Map();
  const runtime = new ChartPineRuntime({
    chart,
    bars: tap,
    engine: () => test.engine,
    now: () => timers.now,
    timer: timers.timer,
    onStatus: (next) => {
      statuses = next;
    },
  });
  runtime.setContext({ ...CONTEXT, ...options.context });
  return {
    test,
    chart,
    tap,
    timers,
    runtime,
    status: (id: string) => statuses.get(id),
    /** The engine's name for instance `id` (`chart<n>-<id>`). */
    id: (id: string) =>
      test.calls
        .find((call) => call.startsWith('createInstance ') && call.endsWith(`-${id}`))
        ?.slice('createInstance '.length) ?? `unknown-${id}`,
    statuses: () => statuses,
    /** Runs `instances` over `history`, and waits for the runs. */
    async start(instances: PineInstanceConfig[], history: Candle[] = hourly(30)) {
      tap.setBars(block(history));
      runtime.setInstances(instances);
      await flush();
    },
  };
}

const CONFIRMED =
  '//@version=6\nindicator("Confirmed", overlay = true)\nplot(barstate.isconfirmed ? 1 : 0)\n';
const VISIBLE =
  '//@version=6\nindicator("Visible", overlay = true)\nplot(chart.left_visible_bar_time)\n';
const LENGTH =
  '//@version=6\nindicator("Length", overlay = true)\nlength = input.int(3, "Length")\nplot(ta.sma(close, length))\n';
const LIMIT =
  '//@version=6\nindicator("Limit", overlay = true)\nif close > 1000\n    runtime.error("Too high")\nplot(close)\n';
const SECONDS =
  '//@version=6\nindicator("Seconds", overlay = true)\nplot(timeframe.in_seconds())\n';
const BROKEN = '//@version=6\nindicator("Broken", overlay = true)\nplot(close / na_function())\n';
/**
 * A script whose runs the test engine answers with the engine's own failure (`failed: trap`),
 * which no script can cause on purpose.
 */
const CRASH = '//@version=6\nindicator("Crash", overlay = true)\nplot(close)\n';
const TRAP = { kind: 'failed', failure: { code: 'trap', message: 'the engine failed' } } as const;

const closes = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => 100 + from + index);

describe('ChartRuns (host/pine/chart)', () => {
  it('a_run_restarts_when_any_bar_changes_and_never_for_the_same_bars', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)]);
    const runs = page.test.count('run');
    expect(runs).toBe(1);
    page.tap.setBars(block(hourly(30)));
    await flush();
    expect(page.test.count('run')).toBe(runs);
    // A change behind the newest bar is a change of data too.
    const inner = hourly(30).map((bar, index) =>
      index === 5 ? { ...bar, close: bar.close + 0.5 } : bar,
    );
    page.tap.setBars(block(inner));
    await flush();
    expect(page.test.count('run')).toBe(runs + 1);
    expect(page.chart.plot('a')[5]).toBe(105.5);
  });

  it('a_chart_with_no_visible_script_keeps_no_runs_and_no_bars', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)]);
    expect(page.test.count('createFeed')).toBe(1);
    page.runtime.setInstances([instance('a', PLAIN, { visible: false })]);
    await flush();
    expect(page.test.count('dropFeed')).toBe(1);
    expect(page.chart.views.has('a')).toBe(false);
    expect(page.statuses().size).toBe(0);
    page.tap.spliceBars(30, block(hourly(1, 30)));
    await flush();
    expect(page.test.count('run')).toBe(1);
    expect(page.status('a')?.busy ?? false).toBe(false);
  });

  it('a_restart_is_a_new_epoch_and_keeps_the_last_valid_output_up', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)]);
    const epoch = page.status('a')?.epoch ?? 0;
    expect(page.chart.plot('a')).toEqual(closes(0, 30));
    page.runtime.setInstances([instance('a', BROKEN)]);
    await flush();
    expect(page.chart.views.has('a')).toBe(true);
    expect(page.chart.plot('a')).toEqual(closes(0, 30));
    expect(page.status('a')?.epoch).toBeGreaterThan(epoch);
    expect(page.status('a')?.problem?.kind).toBe('compile');
  });
});

describe('the chart-run rules (ours)', () => {
  it('adding a script runs it over the history and puts its output on the chart', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN, { name: 'Plain' })]);
    expect(page.chart.plot('a')).toEqual(closes(0, 30));
    expect(page.chart.views.get('a')?.placement).toEqual({
      name: 'Plain',
      visible: true,
      visualOrder: 'script',
      paneCollapsed: false,
      order: 0,
    });
    expect(page.status('a')).toMatchObject({ busy: false, problem: null });
    expect(page.status('a')?.declaration?.title).toBe('Plain');
  });

  it('a live tick runs the script again, and a new bar follows it', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)]);
    const tick = { ...(hourly(30)[29] as Candle), close: 300 };
    page.tap.spliceBars(29, block([tick]));
    await flush();
    expect(page.chart.plot('a').at(-1)).toBe(300);
    page.tap.spliceBars(30, block(hourly(1, 30)));
    await flush();
    expect(page.chart.plot('a')).toHaveLength(31);
    expect(page.chart.plot('a').at(-1)).toBe(130);
    expect(page.test.count('spliceFeed')).toBe(2);
    expect(page.test.count('createFeed')).toBe(1);
  });

  it('the newest bar runs again 250 ms after its close, so once-per-close logic fires', async () => {
    const page = await rig();
    // The newest bar closes at 30 h − 1 ms; the clock is ten minutes before.
    page.timers.now = 30 * HOUR - 600_000;
    await page.start([instance('a', CONFIRMED)]);
    expect(page.chart.plot('a').at(-1)).toBe(0);
    const runs = page.test.count('run');
    page.timers.advance(600_000 - 1 + 249);
    await flush();
    expect(page.test.count('run')).toBe(runs);
    page.timers.advance(1);
    await flush();
    expect(page.test.count('run')).toBe(runs + 1);
    expect(page.chart.plot('a').at(-1)).toBe(1);
  });

  it('older bars in front run the script over them too', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)], hourly(30, 10));
    page.tap.prependBars(block(hourly(10)));
    await flush();
    expect(page.test.count('prependFeed')).toBe(1);
    expect(page.chart.plot('a')).toEqual(closes(0, 40));
  });

  it('only a script that reads the visible range runs again when the chart scrolls', async () => {
    const page = await rig();
    await page.start([instance('plain', PLAIN), instance('visible', VISIBLE)]);
    const plainId = page.id('plain');
    const visibleId = page.id('visible');
    page.runtime.setVisibleRange([5 * HOUR, 20 * HOUR]);
    await flush();
    expect(page.test.count('run', plainId)).toBe(1);
    expect(page.test.count('run', visibleId)).toBe(2);
    expect(page.chart.plot('visible').at(-1)).toBe(5 * HOUR);
    page.runtime.setVisibleRange([5 * HOUR, 20 * HOUR]);
    await flush();
    expect(page.test.count('run', visibleId)).toBe(2);
  });

  it('new inputs restart the script with them; a style change restyles and runs nothing', async () => {
    const page = await rig();
    await page.start([instance('a', LENGTH)]);
    expect(page.chart.plot('a')[2]).toBe(101);
    const epoch = page.status('a')?.epoch ?? 0;
    page.runtime.setInstances([
      instance('a', LENGTH, { inputs: { length: { kind: 'int', value: 5 } } }),
    ]);
    await flush();
    expect(page.chart.plot('a')[2]).toBeNull();
    expect(page.chart.plot('a')[4]).toBe(102);
    expect(page.status('a')?.epoch).toBeGreaterThan(epoch);
    const [row] = await page.runtime.styleRows('a');
    const runs = page.test.count('run');
    page.runtime.setInstances([
      instance('a', LENGTH, {
        inputs: { length: { kind: 'int', value: 5 } },
        styleOverrides: { [`plot.${row?.outputId}.color`]: '00FF00FF' },
      }),
    ]);
    await flush();
    expect(page.test.count('run')).toBe(runs);
    expect(page.test.count('setStyle')).toBe(1);
    expect(page.chart.views.get('a')?.view.plots[0]?.color).toBe(0x00ff00ff);
  });

  it('a theme change restarts every script', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)]);
    page.runtime.setContext({ ...CONTEXT, theme: CHART_THEME_LIGHT });
    await flush();
    expect(page.test.count('createInstance')).toBe(2);
    expect(page.test.count('createFeed')).toBe(1);
  });

  it('a run that stops at a bar keeps the last valid output on the chart', async () => {
    const page = await rig();
    await page.start([instance('a', LIMIT)]);
    const tick = { ...(hourly(30)[29] as Candle), close: 2000, high: 2000 };
    page.tap.spliceBars(29, block([tick]));
    await flush();
    expect(page.chart.plot('a')).toEqual(closes(0, 30));
    expect(page.status('a')?.problem).toMatchObject({ kind: 'runtime', retry: false });
    expect(page.status('a')?.problem?.message).toContain('Too high');
    const back = { ...(hourly(30)[29] as Candle), close: 140 };
    page.tap.spliceBars(29, block([back]));
    await flush();
    expect(page.status('a')?.problem).toBeNull();
    expect(page.chart.plot('a').at(-1)).toBe(140);
  });

  it('a crash fails that script alone, and Try again makes it anew', async () => {
    const page = await rig();
    page.test.answerSource(CRASH, TRAP);
    await page.start([instance('crash', CRASH), instance('plain', PLAIN)]);
    expect(page.status('crash')?.problem).toMatchObject({ kind: 'trap', retry: true });
    expect(page.chart.views.has('crash')).toBe(false);
    expect(page.chart.plot('plain')).toEqual(closes(0, 30));
    page.tap.spliceBars(30, block(hourly(1, 30)));
    await flush();
    expect(page.chart.plot('plain')).toHaveLength(31);
    const created = page.test.count('createInstance', page.id('crash'));
    page.runtime.retry('crash');
    await flush();
    expect(page.test.count('dropInstance', page.id('crash'))).toBe(1);
    expect(page.test.count('createInstance', page.id('crash'))).toBe(created + 1);
  });

  it('a deadline stops that script until Try again, on an engine made again', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN), instance('b', PLAIN)]);
    const id = page.id('a');
    page.test.answer(id, { kind: 'failed', failure: { code: 'deadline', message: 'watchdog' } });
    page.tap.spliceBars(30, block(hourly(1, 30)));
    await flush();
    expect(page.status('a')?.problem).toMatchObject({ kind: 'deadline', retry: true });
    expect(page.test.count('createFeed')).toBe(2);
    expect(page.chart.plot('b')).toHaveLength(31);
    const runs = page.test.count('run', id);
    page.tap.spliceBars(31, block(hourly(1, 31)));
    await flush();
    expect(page.test.count('run', id)).toBe(runs);
    page.runtime.retry('a');
    await flush();
    expect(page.status('a')?.problem).toBeNull();
    expect(page.chart.plot('a')).toHaveLength(32);
  });

  it('a run that reaches the engine deadline is a deadline, not a runtime error', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)]);
    page.test.answer(page.id('a'), {
      kind: 'output',
      delta: { rev: 99, base: null, full: { ...emptyOutput(), barCount: 30 } },
      alerts: [],
      logs: null,
      error: {
        code: 'PINE8007',
        severity: 'error',
        category: 'cancellation',
        message: 'Script execution exceeded the time limit.',
        range: { start: { line: 0, column: 0, offset: 0 }, end: { line: 0, column: 0, offset: 0 } },
      },
      rebuilt: false,
    });
    page.tap.spliceBars(30, block(hourly(1, 30)));
    await flush();
    expect(page.status('a')?.problem?.kind).toBe('deadline');
    expect(page.chart.plot('a')).toEqual(closes(0, 30));
  });

  it('a script whose other markets would not load waits for Try again', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)]);
    page.test.answer(page.id('a'), {
      kind: 'failed',
      failure: { code: 'data-exhausted', message: 'rounds' },
    });
    page.tap.spliceBars(30, block(hourly(1, 30)));
    await flush();
    expect(page.status('a')?.problem).toMatchObject({ kind: 'data', retry: true });
  });

  it('a script’s first run under way for 400 ms shows as busy until its answer', async () => {
    const page = await rig();
    await page.start([instance('b', PLAIN)]);
    // The runtime names its engine instances after itself: `a` will be b's sibling.
    const held = page.test.hold(page.id('b').replace(/-b$/, '-a'));
    page.runtime.setInstances([instance('b', PLAIN), instance('a', PLAIN)]);
    await flush();
    expect(page.status('a')?.busy).toBe(false);
    page.timers.advance(399);
    expect(page.status('a')?.busy).toBe(false);
    page.timers.advance(1);
    expect(page.status('a')?.busy).toBe(true);
    expect(page.status('b')?.busy, 'the other script waits for nothing').toBe(false);
    held.release();
    await flush();
    expect(page.status('a')?.busy).toBe(false);
    expect(page.chart.plot('a')).toHaveLength(30);
  });

  it('a run after new inputs shows as busy too, and the ticks after it do not', async () => {
    const page = await rig();
    await page.start([instance('a', LENGTH)]);
    let held = page.test.hold(page.id('a'));
    page.runtime.setInstances([
      instance('a', LENGTH, { inputs: { length: { kind: 'int', value: 5 } } }),
    ]);
    await flush();
    page.timers.advance(400);
    expect(page.status('a')?.busy).toBe(true);
    held.release();
    await flush();
    expect(page.status('a')?.busy).toBe(false);

    held = page.test.hold(page.id('a'));
    page.tap.spliceBars(30, block(hourly(1, 30)));
    await flush();
    page.timers.advance(1_000);
    expect(page.status('a')?.busy, 'a live tick').toBe(false);
    held.release();
    await flush();
  });

  it('a live tick’s run never shows as busy, however long it is held', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)]);
    const held = page.test.hold(page.id('a'));
    page.tap.spliceBars(30, block(hourly(1, 30)));
    await flush();
    page.timers.advance(5_000);
    expect(page.status('a')?.busy).toBe(false);
    held.release();
    await flush();
    expect(page.chart.plot('a')).toHaveLength(31);
    expect(page.status('a')?.busy).toBe(false);
  });

  it('a live tick waiting behind another script’s run shows no busy either', async () => {
    const page = await rig();
    await page.start([instance('b', PLAIN), instance('a', PLAIN)]);
    const held = page.test.hold(page.id('b'));
    page.tap.spliceBars(30, block(hourly(1, 30)));
    await flush();
    page.timers.advance(2_000);
    // a's run is queued behind b's held one: both are ticks of scripts that have their output.
    expect(page.chart.plot('a')).toHaveLength(30);
    expect(page.status('a')?.busy).toBe(false);
    expect(page.status('b')?.busy).toBe(false);
    held.release();
    await flush();
    expect(page.chart.plot('a')).toHaveLength(31);
  });

  it('a run over older history put in front shows as busy', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)], hourly(30, 10));
    const held = page.test.hold(page.id('a'));
    page.tap.prependBars(block(hourly(10)));
    await flush();
    page.timers.advance(400);
    expect(page.status('a')?.busy).toBe(true);
    held.release();
    await flush();
    expect(page.status('a')?.busy).toBe(false);
    expect(page.chart.plot('a')).toHaveLength(40);
  });

  it('a run asked for while one is under way waits, and only the newest is made', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)]);
    const held = page.test.hold(page.id('a'));
    page.tap.spliceBars(30, block(hourly(1, 30)));
    await flush();
    for (const close of [500, 600, 700]) {
      page.tap.spliceBars(30, block([{ ...(hourly(1, 30)[0] as Candle), close }]));
    }
    await flush();
    expect(page.test.count('run')).toBe(2);
    held.release();
    await flush();
    expect(page.test.count('run')).toBe(3);
    expect(page.chart.plot('a').at(-1)).toBe(700);
  });

  it('request.security reads other markets through the server’s candles', async () => {
    const asked: LatestCandlesRequest[] = [];
    const candles: CandleFetcher = {
      async fetchLatest(request) {
        asked.push(request);
        return hourly(30).map((bar) => ({ ...bar, close: bar.close * 10 }));
      },
    };
    const page = await rig({ candles });
    const source =
      '//@version=6\nindicator("Other", overlay = true)\nplot(request.security("BINANCE:ETHUSDT", "60", close))\n';
    await page.start([instance('a', source)]);
    expect(asked[0]).toMatchObject({ source: 'binance', symbol: 'ETHUSDT', timeframe: '1h' });
    expect(page.chart.plot('a').at(-1)).toBe(1290);
  });

  it('another market makes a new feed and runs the scripts on its bars', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN)]);
    page.tap.setMarket(null);
    page.runtime.setContext({ ...CONTEXT, market: { source: 'binance', symbol: 'ETHUSDT' } });
    await flush();
    // What ran on the market before leaves with its bars (the second charts review's R17).
    expect(page.chart.views.has('a')).toBe(false);
    page.tap.setBars(block(hourly(20, 50)));
    await flush();
    expect(page.test.count('createFeed')).toBe(2);
    expect(page.chart.plot('a')).toEqual(closes(50, 70));
  });

  it('a price-based chart runs its scripts over the bars it builds, at the candles’ length', async () => {
    const page = await rig({ context: { chartType: 'heikin_ashi' } });
    await page.start([instance('a', PLAIN), instance('s', SECONDS)]);
    const built = constructedBars(block(hourly(30)), 'heikin_ashi', page.timers.now);
    const expected = [];
    for (let at = 5; at < (built?.length ?? 0); at += 7) expected.push(built?.[at] ?? 0);
    expect(page.chart.plot('a')).toEqual(expected);
    expect(page.chart.plot('s').at(-1)).toBe(3600);
  });

  it('a phone runs its scripts over the newest bars only', async () => {
    const page = await rig({ context: { cap: 10 } });
    await page.start([instance('a', PLAIN)]);
    expect(page.chart.plot('a')).toEqual(closes(20, 30));
  });

  it('a chart that takes no indicators runs none', async () => {
    const page = await rig({ context: { takesIndicators: false } });
    await page.start([instance('a', PLAIN)]);
    expect(page.test.calls).toEqual([]);
    expect(page.chart.views.size).toBe(0);
  });

  it('an engine that fails is made again once, then waits for Try again', async () => {
    const page = await rig();
    page.test.fail('createFeed', 2);
    await page.start([instance('a', PLAIN)]);
    expect(page.test.count('createFeed')).toBe(2);
    expect(page.status('a')?.problem?.kind).toBe('engine');
    page.runtime.retry('a');
    await flush();
    expect(page.status('a')?.problem).toBeNull();
    expect(page.chart.plot('a')).toEqual(closes(0, 30));
  });

  it('removing a script drops it; the order and the look of the others only move them', async () => {
    const page = await rig();
    await page.start([instance('a', PLAIN), instance('b', PLAIN)]);
    const runs = page.test.count('run');
    page.runtime.setInstances([
      instance('b', PLAIN, { name: 'B', paneCollapsed: true, visualOrder: 'behind' }),
    ]);
    await flush();
    expect(page.chart.views.has('a')).toBe(false);
    expect(page.test.count('dropInstance', page.id('a'))).toBe(1);
    expect(page.chart.views.get('b')?.placement).toEqual({
      name: 'B',
      visible: true,
      visualOrder: 'behind',
      paneCollapsed: true,
      order: 0,
    });
    expect(page.test.count('run')).toBe(runs);
  });
});

function emptyOutput() {
  return {
    overlay: true,
    barCount: 0,
    behindChart: false,
    plots: [],
    hlines: [],
    markers: [],
    arrows: [],
    backgrounds: [],
    barColors: [],
    fills: [],
    candles: [],
    lines: [],
    labels: [],
    boxes: [],
    linefills: [],
    polylines: [],
    tables: [],
    strategy: null,
  };
}

describe('the second charts review', () => {
  it('R10: a script’s new output asks its chart for a frame, which paints it; nothing else does', async () => {
    const test = await testEngine();
    const chart = chartTestEngine();
    const tap = new ChartBarsTap(chart);
    const timers = new FakeTimers();
    timers.now = 40 * HOUR;
    const runtime = new ChartPineRuntime({
      chart,
      bars: tap,
      engine: () => test.engine,
      now: () => timers.now,
      timer: timers.timer,
      onStatus: () => {},
    });
    runtime.setContext(CONTEXT);
    tap.setMarket({ market: CONTEXT.market, timeframe: '1h' });
    tap.setBars(block(hourly(30)));
    runtime.setInstances([instance('a', PLAIN)]);
    await flush();
    paintAll(chart);
    expect(chart.needsFrame()).toBe(false);

    // A tick: the run's new output is the chart's to paint.
    tap.spliceBars(29, block([{ ...hourly(30)[29], close: 150 } as Candle]));
    paintAll(chart);
    await flush();
    expect(chart.needsFrame()).toBe(true);
    const lastPlot = chart.frame().pine[0]?.output.plots[0]?.values;
    expect(lastPlot?.[29]).toBe(150);
    paintAll(chart);
    expect(chart.needsFrame()).toBe(false);
    runtime.dispose();
  });

  /** The closes of the bars a real chart draws of `candles` in `type` and `style`. */
  function drawnCloses(candles: readonly Candle[], type: ChartType, style: ChartStyle) {
    const chart = chartTestEngine();
    chart.setMarket({ market: CONTEXT.market, timeframe: '1h' });
    chart.setChartType(type);
    chart.setStyle(style);
    chart.setBars(block(candles));
    const { bars } = chart.frame();
    const out: number[] = [];
    for (let at = 5; at < bars.length; at += 7) out.push(bars[at] ?? 0);
    return out;
  }

  it('R12: a Renko chart’s scripts run over the bricks its style builds, as the chart draws them', async () => {
    const coarse: ChartStyle = { renko: { size: { method: 'traditional', amount: 3 } } };
    const page = await rig({ context: { chartType: 'renko', style: coarse } });
    await page.start([instance('a', PLAIN)]);
    expect(page.chart.plot('a')).toEqual(drawnCloses(hourly(30), 'renko', coarse));
    expect(page.chart.plot('a').slice(0, 3)).toEqual([103, 106, 109]);

    // Another brick size builds other bricks: the scripts start again on them.
    const fine: ChartStyle = { renko: { size: { method: 'traditional', amount: 2 } } };
    page.runtime.setContext({ ...CONTEXT, chartType: 'renko', style: fine });
    await flush();
    expect(page.chart.plot('a')).toEqual(drawnCloses(hourly(30), 'renko', fine));
    expect(page.test.count('createFeed')).toBe(2);

    // A colour builds nothing: the scripts are left as they are.
    page.runtime.setContext({
      ...CONTEXT,
      chartType: 'renko',
      style: { ...fine, bullish: 0x00ff00ff },
    });
    await flush();
    expect(page.test.count('createFeed')).toBe(2);
  });
});
