// The PineTS engine through `PineEngine`. The cases named in snake_case are ported from DegenView
// src/pine/runtime/execution.rs (GPL-3.0-only); where docs/pine-ts.md decides
// otherwise, the case says so and §5 lists the difference.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import {
  CHART_THEME_LIGHT,
  type InstanceSpec,
  type OutputDelta,
  type PineAlertEvent,
  type PineEngine,
  type RunResult,
  type SymbolInfo,
} from '@md/protocol/pine';
import { SyntheticSecurityData, syntheticBars, toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import type { DecodedOutputSnapshot } from '../decode/index.ts';
import { PineOutputStore } from '../output-store/index.ts';
import { createPineTsEngine, type PineTsEngineOptions } from './engine.ts';
import { EngineFaultError } from './faults.ts';

const MINUTE = 60_000;

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};

/** DegenView's test bar: one minute long, flat at `close`. */
function bar(openTime: number, close: number): Candle {
  return {
    openTime,
    closeTime: openTime + MINUTE,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1,
  };
}

/** `count` one-minute bars, all long closed by the time `AFTER` comes. */
function history(count: number): Candle[] {
  return Array.from({ length: count }, (_, i) => bar(i * MINUTE, 10 + i));
}

const AFTER = 1_000_000_000;

function spec(source: string, overrides: Partial<InstanceSpec> = {}): InstanceSpec {
  return {
    feed: 'chart',
    source,
    inputs: {},
    theme: CHART_THEME_LIGHT,
    alertMode: true,
    logs: false,
    styleOverrides: {},
    visibleRange: null,
    ...overrides,
  };
}

/** An engine with one feed and one instance, and a store that follows what it hands over. */
async function controller(
  source: string,
  bars: readonly Candle[],
  options: { symbol?: SymbolInfo; spec?: Partial<InstanceSpec>; engine?: PineTsEngineOptions } = {},
) {
  const engine = createPineTsEngine(options.engine);
  await engine.createFeed('chart', options.symbol ?? SYMBOL, toBarBlock(bars));
  const created = await engine.createInstance('i', spec(source, options.spec));
  expect(created.kind).toBe('created');
  const store = new PineOutputStore();
  return {
    engine,
    /** Puts `next` in the feed (every bar replaced) and runs at `nowMs`. */
    async update(next: readonly Candle[], nowMs: number) {
      await engine.spliceFeed('chart', 0, toBarBlock(next));
      return this.run(nowMs);
    },
    async run(nowMs: number): Promise<Output> {
      const result = await engine.run('i', { nowMs });
      return output(result, store);
    },
    /** Takes a delta the engine answered outside `run` (`setStyle`). */
    apply(delta: OutputDelta): void {
      expect(store.apply(delta).kind).toBe('applied');
    },
  };
}

interface Output {
  readonly result: Extract<RunResult, { kind: 'output' }>;
  readonly snapshot: DecodedOutputSnapshot;
}

function output(result: RunResult, store: PineOutputStore): Output {
  if (result.kind !== 'output')
    throw new Error(`expected an output, got ${JSON.stringify(result)}`);
  expect(store.apply(result.delta).kind).toBe('applied');
  if (store.output === null) throw new Error('no output');
  return { result, snapshot: store.output };
}

function lastValue(values: Float64Array | undefined): number | null {
  const value = values?.at(-1);
  return value === undefined || Number.isNaN(value) ? null : value;
}

function plotValues(snapshot: DecodedOutputSnapshot, index = 0): (number | null)[] {
  return Array.from(snapshot.plots[index]?.values ?? [], (v) => (Number.isNaN(v) ? null : v));
}

describe('ported from DegenView execution.rs', () => {
  it('forming_bar_updates_recompute_output_without_growing_history', async () => {
    const c = await controller('//@version=6\nindicator("T")\nplot(close)', [bar(0, 10)]);
    const first = await c.run(30_000);
    expect(first.result.rebuilt).toBe(true);
    expect(lastValue(first.snapshot.plots[0]?.values)).toBe(10);

    const second = await c.update([bar(0, 20)], 40_000);
    expect(second.result.rebuilt).toBe(false);
    expect(second.snapshot.barCount).toBe(1);
    expect(lastValue(second.snapshot.plots[0]?.values)).toBe(20);
  });

  it('alerts_follow_tick_once_per_bar_and_close_frequency', async () => {
    const source = [
      '//@version=6',
      'indicator("T")',
      'alert("all", alert.freq_all)',
      'alert("once", alert.freq_once_per_bar)',
      'alert("close", alert.freq_once_per_bar_close)',
    ].join('\n');
    const c = await controller(source, [bar(0, 10)]);
    const initial = await c.run(10_000);
    expect(initial.result.alerts.map((a) => a.frequency)).toEqual(['all', 'once_per_bar']);

    const tick = await c.update([bar(0, 11)], 20_000);
    expect(tick.result.alerts.map((a) => a.frequency)).toEqual(['all']);

    const close = await c.update([bar(0, 12)], 60_000);
    expect(close.result.alerts.map((a) => a.frequency)).toEqual(['all', 'once_per_bar_close']);
    expect(
      close.result.alerts.some((a) => a.frequency === 'once_per_bar_close' && a.isConfirmed),
    ).toBe(true);
  });

  it('default_strategies_skip_ticks_but_run_on_close', async () => {
    const c = await controller(
      '//@version=6\nstrategy("T", calc_on_every_tick = false)\nplot(close)',
      [bar(0, 10)],
    );
    const tick = await c.run(10_000);
    // The forming bar is left out of the run (§4.j), so the plot has no bar yet.
    expect(tick.snapshot.barCount).toBe(0);
    const close = await c.update([bar(0, 12)], 60_000);
    expect(lastValue(close.snapshot.plots[0]?.values)).toBe(12);
  });

  const FAILS_ON_THE_LAST_BAR =
    '//@version=6\nindicator("T")\nif barstate.islast\n    runtime.error("boom")\nplot(close)';

  it('a_failure_is_still_reported_by_an_update_that_changes_nothing', async () => {
    const bars = history(3);
    const c = await controller(FAILS_ON_THE_LAST_BAR, bars);
    const first = await c.run(AFTER);
    expect(first.result.error?.message).toContain('boom');
    const again = await c.run(AFTER);
    expect(again.result.error?.message).toContain('boom');
    expect(again.result.delta.base).toBe(again.result.delta.rev);
    const andAgain = await c.run(AFTER);
    expect(andAgain.result.error).not.toBeNull();
  });

  it('a_failed_script_stays_stopped_and_keeps_the_bars_before_it', async () => {
    const c = await controller(
      '//@version=6\nindicator("T")\nif bar_index == 1\n    runtime.error("boom")\nplot(close)',
      history(2),
    );
    const failed = await c.run(AFTER);
    expect(failed.result.error?.message).toContain('boom');
    // The bar it failed on is not shown; the one before it is.
    expect(failed.snapshot.barCount).toBe(1);
    expect(plotValues(failed.snapshot)).toEqual([10]);
    // Another closed bar arrives. §4.i runs it in full, it fails on bar 1 again, and still says why.
    const next = await c.update(history(3), AFTER);
    expect(next.result.error?.message).toContain('boom');
    expect(next.snapshot.barCount).toBe(1);
    expect(plotValues(next.snapshot)).toEqual([10]);
    expect(next.result.rebuilt).toBe(false);
  });

  it('a script that fails on a live tick runs again on the next update (DegenView keeps it stopped, §5)', async () => {
    const c = await controller(
      '//@version=6\nindicator("T")\nif barstate.isrealtime and close > 12\n    runtime.error("late")\nplot(close)',
      [...history(3), bar(3 * MINUTE, 11)],
    );
    const withLive = (close: number) => [...history(3), bar(3 * MINUTE, close)];
    const first = await c.run(200_000);
    expect(first.result.error).toBeNull();
    const failed = await c.update(withLive(13), 210_000);
    expect(failed.result.error?.message).toContain('late');
    expect(failed.snapshot.barCount).toBe(3);
    // The price comes back: the full run the failure called for passes, and the error goes.
    const back = await c.update(withLive(11), 220_000);
    expect(back.result.error).toBeNull();
    expect(back.snapshot.barCount).toBe(4);
    const closed = await c.update(withLive(11), 240_000);
    expect(closed.result.error).toBeNull();
    expect(closed.snapshot.barCount).toBe(4);
  });

  it('an_empty_snapshot_forgets_the_failure', async () => {
    const c = await controller(FAILS_ON_THE_LAST_BAR, history(3));
    expect((await c.run(AFTER)).result.error).not.toBeNull();
    await c.engine.dropFeed('chart');
    const engine = c.engine;
    await engine.createFeed('chart', SYMBOL, toBarBlock(history(3)));
    await engine.createInstance('i', spec(FAILS_ON_THE_LAST_BAR));
    const store = new PineOutputStore();
    expect(output(await engine.run('i', { nowMs: AFTER }), store).result.error).not.toBeNull();
    await engine.spliceFeed('chart', 0, new Float64Array());
    const empty = output(await engine.run('i', { nowMs: AFTER }), store);
    expect(empty.result.error).toBeNull();
    expect(empty.result.rebuilt).toBe(true);
    expect(empty.snapshot.barCount).toBe(0);
    expect(output(await engine.run('i', { nowMs: AFTER }), store).result.error).toBeNull();
  });

  it('a_rebuild_replaces_the_standing_failure', async () => {
    const source =
      '//@version=6\nindicator("T")\nif barstate.islast and bar_index > 2\n    runtime.error("boom")\nplot(close)';
    const c = await controller(source, history(3));
    expect((await c.run(AFTER)).result.error).toBeNull();
    expect((await c.update(history(5), AFTER)).result.error).not.toBeNull();
    expect((await c.update(history(3), AFTER)).result.error).toBeNull();
  });

  const EFFECTS_BEFORE_THE_ERROR = [
    '//@version=6',
    'indicator("T")',
    'if bar_index >= 2',
    '    label.new(bar_index, close, "x")',
    '    line.new(bar_index, close, bar_index + 1, close)',
    '    alert("hi", alert.freq_all)',
    'plotshape(bar_index >= 2, style = shape.circle)',
    'bgcolor(bar_index >= 2 ? color.red : na)',
    'if bar_index == 3',
    '    runtime.error("boom")',
    'plot(close)',
  ].join('\n');

  function expectOnlyBarsBeforeTheFailure(snapshot: DecodedOutputSnapshot): void {
    expect(snapshot.barCount).toBe(3);
    expect(snapshot.labels.length, 'labels').toBe(1);
    expect(snapshot.lines.length, 'lines').toBe(1);
    expect(Array.from(snapshot.markers[0]?.values ?? []), 'markers').toEqual([0, 0, 1]);
    expect(snapshot.backgrounds[0]?.colors.length, 'backgrounds').toBe(3);
    expect(snapshot.plots[0]?.values.length, 'plots').toBe(3);
  }

  it('a_failed_history_bar_leaves_none_of_its_effects_in_the_output', async () => {
    const c = await controller(EFFECTS_BEFORE_THE_ERROR, history(5));
    const failed = await c.run(AFTER);
    expect(failed.result.error).not.toBeNull();
    expectOnlyBarsBeforeTheFailure(failed.snapshot);
  });

  it('a_closed_bar_that_fails_when_it_arrives_leaves_none_of_its_effects_in_the_output', async () => {
    const c = await controller(EFFECTS_BEFORE_THE_ERROR, history(3));
    expect((await c.run(AFTER)).result.error).toBeNull();
    const failed = await c.update(history(4), AFTER);
    expect(failed.result.rebuilt).toBe(false);
    expect(failed.result.error).not.toBeNull();
    expectOnlyBarsBeforeTheFailure(failed.snapshot);
  });

  it('a_fill_on_the_failing_bar_is_not_in_the_strategy_report', async () => {
    const source = [
      '//@version=6',
      'strategy("S")',
      'if bar_index == 2',
      '    strategy.entry("L", strategy.long)',
      'if bar_index == 3',
      '    runtime.error("boom")',
      'plot(close)',
    ].join('\n');
    const c = await controller(source, history(5));
    const failed = await c.run(AFTER);
    expect(failed.result.error).not.toBeNull();
    expect(failed.snapshot.strategy?.openTrades).toEqual([]);
    // PineTS keeps no equity per bar (§5).
    expect(failed.snapshot.strategy?.equity).toEqual(new Float64Array());
  });
});

describe('faults (§4.i)', () => {
  it('answers a run past its deadline with PINE8007, the last output standing', async () => {
    const source = [
      '//@version=6',
      'indicator("T")',
      'n = 0',
      'for i = 0 to 1000000000',
      '    n += 1',
      'plot(close)',
    ].join('\n');
    const c = await controller(source, history(3), { engine: { deadlineMs: 1 } });
    const stopped = await c.run(AFTER);
    expect(stopped.result.error).toMatchObject({
      code: 'PINE8007',
      category: 'cancellation',
      message: 'The script took longer than 10 seconds and was stopped.',
    });
    expect(stopped.result.rebuilt).toBe(false);
    expect(stopped.result.alerts).toEqual([]);
    expect(stopped.snapshot.barCount).toBe(0);
    // Nothing changed since: the deadline is still what the instance says.
    expect((await c.run(AFTER)).result.error?.code).toBe('PINE8007');
  });

  it('stops one long bar in the middle of its loop at the deadline (B3)', async () => {
    // PineTS checks the deadline every 256 loop iterations: without it, this bar runs for minutes.
    const source = [
      '//@version=6',
      'indicator("T")',
      'n = 0',
      'if bar_index == 1',
      '    for i = 0 to 1000000000',
      '        n += 1',
      'plot(n)',
    ].join('\n');
    const c = await controller(source, history(3), { engine: { deadlineMs: 50 } });
    expect((await c.run(AFTER)).result.error?.code).toBe('PINE8007');
  });

  it('runs loops past PineTS’s default of 500,000 iterations in a run', async () => {
    // 10 bars of 60,001 iterations: 600,010 in the run, which MAX_LOOPS allows.
    const source = [
      '//@version=6',
      'indicator("T")',
      'n = 0',
      'for i = 0 to 60000',
      '    n += 1',
      'plot(n)',
    ].join('\n');
    const c = await controller(source, history(10));
    const ran = await c.run(AFTER);
    expect(ran.result.error).toBeNull();
    expect(lastValue(ran.snapshot.plots[0]?.values)).toBe(60_001);
  });

  it('runs a script at a time with a fraction of a millisecond (the web app’s clock offset)', async () => {
    // PineTS 0.14.0 refuses a deadline that is not a whole number: the run's clock must not pass
    // one on, or every script in the run traps.
    const c = await controller('//@version=6\nindicator("T")\nplot(close)', history(3));
    const ran = await c.run(AFTER + 0.5);
    expect(ran.result.error).toBeNull();
    expect(lastValue(ran.snapshot.plots[0]?.values)).toBe(12);
  });

  it('refuses a deadline that is not a whole number of milliseconds', () => {
    expect(() => createPineTsEngine({ deadlineMs: 0 })).toThrow(RangeError);
    expect(() => createPineTsEngine({ deadlineMs: 2.5 })).toThrow(RangeError);
  });

  // PineTS 0.13.1 limited each loop to 100,000 iterations (PINE5102 "A loop ran more than 100,000
  // times"). 0.14.0 counts loops across the run ("Execution limits could be bypassed or multiplied"
  // and the shared execution budget, in its changelog): PINE5102 is now any limit of the run's
  // budget, told by PineTS's `RESOURCE_LIMIT` code.
  it('answers a limit of the run’s budget with PINE5102 on the bar it stopped at', async () => {
    const source = [
      '//@version=6',
      'indicator("T")',
      'n = 0.0',
      'if bar_index == 2',
      '    a = array.new_float(200000)',
      '    n := array.size(a)',
      'plot(n)',
    ].join('\n');
    const c = await controller(source, history(4));
    const failed = await c.run(AFTER);
    expect(failed.result.error).toMatchObject({
      code: 'PINE5102',
      category: 'runtime',
      message: 'Bar 2: The requested size exceeds the 100000 element limit.',
    });
    expect(failed.snapshot.barCount).toBe(2);
  });

  it('answers a runtime error with PINE5101, the bar and the method', async () => {
    const source = [
      '//@version=6',
      'indicator("T")',
      'a = array.new_float(0)',
      'x = bar_index == 1 ? array.get(a, 5) : 0.0',
      'plot(x)',
    ].join('\n');
    const c = await controller(source, history(3));
    const failed = await c.run(AFTER);
    expect(failed.result.error?.code).toBe('PINE5101');
    expect(failed.result.error?.message).toMatch(/^Bar 1: .+ \(in array\.get\)$/);
    expect(failed.result.error?.range.start.offset).toBe(0);
  });

  it('answers a failure of the adapter itself as a trap and forgets the instance', async () => {
    const engine = createPineTsEngine({
      observeRun: () => {
        throw new Error('mapping broke');
      },
    });
    await engine.createFeed('chart', SYMBOL, toBarBlock(history(3)));
    await engine.createInstance('i', spec('//@version=6\nindicator("T")\nplot(close)'));
    expect(await engine.run('i', { nowMs: AFTER })).toEqual({
      kind: 'failed',
      failure: { code: 'trap', message: 'mapping broke' },
    });
    await expect(engine.run('i', { nowMs: AFTER })).rejects.toBeInstanceOf(EngineFaultError);
  });

  it('answers unknown feeds and instances, and bars out of order, as engine faults', async () => {
    const engine = createPineTsEngine();
    await expect(engine.run('nope', { nowMs: 0 })).rejects.toMatchObject({
      kind: 'unknown_instance',
    });
    await expect(
      engine.createInstance('i', spec('//@version=6\nindicator("T")')),
    ).rejects.toMatchObject({
      kind: 'unknown_feed',
    });
    await engine.createFeed('chart', SYMBOL, toBarBlock(history(3)));
    await expect(engine.spliceFeed('chart', 5, toBarBlock(history(1)))).rejects.toMatchObject({
      kind: 'bad_bars',
    });
    await expect(engine.prependFeed('chart', toBarBlock(history(2)))).rejects.toMatchObject({
      kind: 'bad_bars',
    });
    await expect(engine.dropFeed('other')).rejects.toMatchObject({ kind: 'unknown_feed' });
  });
});

describe('the run’s budget on live ticks (docs/pinets-upstream.md U9)', () => {
  // Nine closed bars and bar 9 forming until 10 minutes: its ticks come a second apart.
  const FORMING = 9 * MINUTE;
  const ticking = (close: number) => [...history(9), bar(FORMING, close)];

  /** An instance on the forming bar, and the PineTS context each of its runs ended with. */
  async function live(source: string, engine: PineTsEngineOptions) {
    const contexts: unknown[] = [];
    const c = await controller(source, ticking(10), {
      engine: { ...engine, observeRun: (_id, ctx) => contexts.push(ctx) },
    });
    const first = await c.run(FORMING + 1_000);
    expect(first.result.error).toBeNull();
    return { c, contexts };
  }

  it('brings each tick in on the run it holds, past the deadline the run was given', async () => {
    // The ticks come 1 s apart on the run's clock, well past the full run's 50 ms deadline.
    const { c, contexts } = await live('//@version=6\nindicator("T")\nplot(close)', {
      deadlineMs: 50,
    });
    for (let tick = 1; tick <= 3; tick += 1) {
      const ticked = await c.update(ticking(10 + tick), FORMING + 1_000 * (tick + 1));
      expect(ticked.result.error).toBeNull();
      expect(lastValue(ticked.snapshot.plots[0]?.values)).toBe(10 + tick);
    }
    // One PineTS context throughout: every tick went through `updateTail`.
    expect(new Set(contexts).size).toBe(1);
    expect(contexts).toHaveLength(4);
  });

  it('runs a tick in full when PineTS has no provider call left for it', async () => {
    // A full run makes 2 provider calls and each tick one more: 4 leave 2 ticks to each run.
    const { c, contexts } = await live('//@version=6\nindicator("T")\nplot(close)', {
      limits: { maxProviderCalls: 4 },
    });
    for (let tick = 1; tick <= 6; tick += 1) {
      const ticked = await c.update(ticking(10 + tick), FORMING + 1_000 * (tick + 1));
      expect(ticked.result.error).toBeNull();
      expect(ticked.result.rebuilt).toBe(false);
      expect(lastValue(ticked.snapshot.plots[0]?.values)).toBe(10 + tick);
    }
    // The first run and ticks 1 and 2; tick 3 in full, then 4 and 5 on it; tick 6 in full.
    const [a, b, c6] = [...new Set(contexts)];
    expect(contexts).toEqual([a, a, a, b, b, b, c6]);
  });

  it('runs a tick in full when it would go past a limit the run had left, and fails a run past one', async () => {
    const source = '//@version=6\nindicator("T")\nf(x) => x * 2\nplot(f(close))';
    // The full run calls f 10 times and each tick once more: tick 2 would be the 12th call.
    const { c, contexts } = await live(source, { limits: { maxFunctionCalls: 11 } });
    for (let tick = 1; tick <= 3; tick += 1) {
      const ticked = await c.update(ticking(10 + tick), FORMING + 1_000 * (tick + 1));
      expect(ticked.result.error).toBeNull();
      expect(lastValue(ticked.snapshot.plots[0]?.values)).toBe(2 * (10 + tick));
    }
    // The first run and tick 1; tick 2 in full, then tick 3 on it.
    const [a, b] = [...new Set(contexts)];
    expect(contexts).toEqual([a, a, b, b]);

    const short = await controller(source, ticking(10), {
      engine: { limits: { maxFunctionCalls: 5 } },
    });
    const failed = await short.run(FORMING + 1_000);
    expect(failed.result.error).toMatchObject({
      code: 'PINE5102',
      message: 'Bar 5: Script execution budget exceeded: function calls.',
    });
  });

  it('runs the longest history the chart keeps with a request.security series (U8)', async () => {
    // 100,000 hourly chart bars and the daily ones of another market: RUN_LIMITS let it run, where
    // PineTS's defaults (100,000 bars and raw bars in a run) stop it on its first bar.
    const bars = syntheticBars(100_000, { spacingMs: 3_600_000 });
    const source = '//@version=6\nindicator("T")\nplot(request.security("ETHUSDT", "D", close))';
    const security = SyntheticSecurityData.over(bars);
    const c = await controller(source, bars, { engine: { security } });
    const ran = await c.run(AFTER * 10_000);
    expect(ran.result.error).toBeNull();
    expect(ran.snapshot.barCount).toBe(100_000);
    expect(lastValue(ran.snapshot.plots[0]?.values)).not.toBeNull();

    const defaults = { maxBars: 100_000, maxProviderRawBars: 100_000 };
    const stopped = await controller(source, bars, { engine: { security, limits: defaults } });
    expect((await stopped.run(AFTER * 10_000)).result.error).toMatchObject({
      code: 'PINE5102',
      message: 'Bar 0: Script execution budget exceeded: provider raw bars.',
    });
  }, 60_000);
});

describe('instances', () => {
  it('refuses a script with a compile error, and a library', async () => {
    const engine = createPineTsEngine();
    await engine.createFeed('chart', SYMBOL, toBarBlock(history(3)));
    const broken = await engine.createInstance(
      'a',
      spec('//@version=6\nindicator("T")\nplot(close'),
    );
    expect(broken).toMatchObject({ kind: 'invalid', diagnostic: { code: 'PINE5001' } });
    const library = await engine.createInstance(
      'b',
      spec('//@version=6\nlibrary("L")\nexport f(x) => x'),
    );
    expect(library).toMatchObject({ kind: 'invalid', diagnostic: { code: 'PINE3001' } });
  });

  it('drops a feed with its instances', async () => {
    const c = await controller('//@version=6\nindicator("T")\nplot(close)', history(3));
    await c.engine.dropFeed('chart');
    await expect(c.engine.run('i', { nowMs: AFTER })).rejects.toMatchObject({
      kind: 'unknown_instance',
    });
  });

  it('rebuilds after a prepend and after a splice before the last bar', async () => {
    const bars = history(6);
    const c = await controller('//@version=6\nindicator("T")\nplot(close)', bars.slice(2));
    expect((await c.run(AFTER)).result.rebuilt).toBe(true);
    await c.engine.prependFeed('chart', toBarBlock(bars.slice(0, 2)));
    const prepended = await c.run(AFTER);
    expect(prepended.result.rebuilt).toBe(true);
    expect(prepended.snapshot.barCount).toBe(6);
    await c.engine.spliceFeed('chart', 3, toBarBlock([bar(3 * MINUTE, 99), ...bars.slice(4)]));
    const spliced = await c.run(AFTER);
    expect(spliced.result.rebuilt).toBe(true);
    expect(plotValues(spliced.snapshot)[3]).toBe(99);
  });

  it('hands its inputs to PineTS: numbers, a colour, a source, an enum by its title', async () => {
    const source = [
      '//@version=6',
      'indicator("T")',
      'enum Mode',
      '    fast = "Fast one"',
      '    slow = "Slow one"',
      'length = input.int(3, "Length")',
      'tint = input.color(color.red, "Tint")',
      'src = input.source(close, "Source")',
      'mode = input.enum(Mode.fast, "Mode")',
      'plot(length)',
      'plot(color.g(tint))',
      'plot(src)',
      'plot(mode == Mode.slow ? 1 : 0)',
    ].join('\n');
    const bars = [{ ...bar(0, 10), high: 15 }];
    const c = await controller(source, bars, {
      spec: {
        inputs: {
          length: { kind: 'int', value: 7 },
          tint: { kind: 'color', value: 0x00_80_00_ff },
          src: { kind: 'source', value: 'high' },
          mode: { kind: 'string', value: 'Mode.slow' },
        },
      },
    });
    const ran = await c.run(AFTER);
    expect(ran.result.error).toBeNull();
    expect(ran.snapshot.plots.map((plot) => lastValue(plot.values))).toEqual([7, 128, 15, 1]);
  });

  it('restyles its output and lists its style rows', async () => {
    const c = await controller(
      '//@version=6\nindicator("T")\nplot(close, "Close", color = color.red)',
      history(3),
    );
    await c.run(AFTER);
    const rows = await c.engine.styleRows('i');
    expect(rows).toEqual([
      { kind: 'plot', outputId: 0, title: 'Close', defaultColor: 0xf2_36_45_ff, defaultWidth: 1 },
    ]);
    const delta = await c.engine.setStyle('i', { 'plot.0.color': '00FF00FF' });
    expect('full' in delta && delta.full.plots[0]?.color).toBe(0x00_ff_00_ff);
    c.apply(delta);
    // A later run keeps the choice.
    const next = await c.update(history(4), AFTER);
    expect(next.snapshot.plots[0]?.color).toBe(0x00_ff_00_ff);
  });
});

describe('what the hook installs (§4.h.4)', () => {
  const STATE_SCRIPT = [
    '//@version=6',
    'indicator("T")',
    'plot(barstate.isrealtime ? 1 : 0, "realtime")',
    'plot(barstate.isconfirmed ? 1 : 0, "confirmed")',
    'plot(barstate.isnew ? 1 : 0, "new")',
    'plot(barstate.islastconfirmedhistory ? 1 : 0, "lch")',
    'plot(barstate.isfirst ? 1 : 0, "first")',
    'plot(barstate.islast ? 1 : 0, "last")',
    'plot(timenow, "now")',
    'plot(chart.is_heikinashi ? 1 : 0, "ha")',
    'plot(color.r(chart.bg_color), "bg")',
  ].join('\n');

  function column(snapshot: DecodedOutputSnapshot, title: string): (number | null)[] {
    const plot = snapshot.plots.find((p) => p.title === title);
    return Array.from(plot?.values ?? [], (v) => (Number.isNaN(v) ? null : v));
  }

  it('gives history, the forming bar, a tick and its close their bar state', async () => {
    const forming = { ...bar(3 * MINUTE, 13), closeTime: UNCONFIRMED_CLOSE_TIME };
    const c = await controller(STATE_SCRIPT, [...history(3), forming], {
      symbol: { ...SYMBOL, chart: 'heikin_ashi' },
    });
    const live = await c.run(3 * MINUTE + 1_000);
    expect(column(live.snapshot, 'realtime')).toEqual([0, 0, 0, 1]);
    expect(column(live.snapshot, 'confirmed')).toEqual([1, 1, 1, 0]);
    expect(column(live.snapshot, 'new')).toEqual([1, 1, 1, 1]);
    expect(column(live.snapshot, 'lch')).toEqual([0, 0, 1, 0]);
    expect(column(live.snapshot, 'first')).toEqual([1, 0, 0, 0]);
    expect(column(live.snapshot, 'last')).toEqual([0, 0, 0, 1]);
    expect(column(live.snapshot, 'now').at(-1)).toBe(3 * MINUTE + 1_000);
    expect(column(live.snapshot, 'ha').at(-1)).toBe(1);
    expect(column(live.snapshot, 'bg').at(-1)).toBe(255);

    const tick = await c.update(
      [...history(3), { ...forming, close: 14, high: 14 }],
      3 * MINUTE + 2_000,
    );
    expect(column(tick.snapshot, 'new').at(-1)).toBe(0);
    expect(column(tick.snapshot, 'now').at(-1)).toBe(3 * MINUTE + 2_000);

    const closed = await c.update([...history(3), bar(3 * MINUTE, 14)], 5 * MINUTE);
    expect(column(closed.snapshot, 'realtime').at(-1)).toBe(1);
    expect(column(closed.snapshot, 'confirmed').at(-1)).toBe(1);
  });

  it('counts a closed history as history, its last bar the last confirmed one', async () => {
    const c = await controller(STATE_SCRIPT, history(3));
    const ran = await c.run(AFTER);
    expect(column(ran.snapshot, 'realtime')).toEqual([0, 0, 0]);
    expect(column(ran.snapshot, 'lch')).toEqual([0, 0, 1]);
    expect(column(ran.snapshot, 'ha').at(-1)).toBe(0);
  });
});

describe('the alerts of §4.f, worked example', () => {
  const ROOT = resolve(import.meta.dirname, '../../../protocol/test/fixtures/pine');
  const source = readFileSync(resolve(ROOT, 'scripts/logs-and-alerts.pine'), 'utf8');
  const recorded = JSON.parse(readFileSync(resolve(ROOT, 'runs/logs-and-alerts.json'), 'utf8')) as {
    alerts: PineAlertEvent[];
  };

  it('hands over DegenView six events, step by step, through updateTail', async () => {
    const HISTORY = 150;
    const all = syntheticBars(HISTORY + 2, { spacingMs: 3_600_000 });
    const next = all[HISTORY] as Candle;
    const after = all[HISTORY + 1] as Candle;
    const forming = (tick: number): Candle => {
      const close = next.open + ((next.close - next.open) * tick) / 3;
      return {
        openTime: next.openTime,
        closeTime: UNCONFIRMED_CLOSE_TIME,
        open: next.open,
        high: Math.max(next.open, close),
        low: Math.min(next.open, close),
        close,
        volume: (next.volume * tick) / 3,
      };
    };
    const engine: PineEngine = createPineTsEngine();
    await engine.createFeed('chart', SYMBOL, toBarBlock(all.slice(0, HISTORY)));
    await engine.createInstance('i', spec(source));
    const steps: PineAlertEvent[][] = [];
    const run = async (nowMs: number) => {
      const result = await engine.run('i', { nowMs });
      if (result.kind !== 'output') throw new Error(result.kind);
      steps.push(result.alerts);
    };
    await run(next.openTime);
    for (let tick = 1; tick <= 3; tick += 1) {
      await engine.spliceFeed('chart', HISTORY, toBarBlock([forming(tick)]));
      await run(next.openTime + tick * MINUTE);
      if (tick === 2) await run(next.openTime + tick * MINUTE + 1);
    }
    await engine.spliceFeed('chart', HISTORY, toBarBlock([next]));
    await run(next.closeTime);
    await engine.spliceFeed('chart', HISTORY + 1, toBarBlock([after]));
    await run(after.closeTime);

    // §4.f's table: history, three ticks (the second twice), the close, the next bar.
    expect(steps.map((step) => step.length)).toEqual([0, 2, 1, 0, 1, 2, 0]);
    const shape = (events: readonly PineAlertEvent[]) =>
      events.map((e) => [e.bar, e.time, e.message, e.frequency, e.isRealtime, e.isConfirmed]);
    expect(shape(steps.flat())).toEqual(shape(recorded.alerts));
    expect(steps.flat().map((e) => e.site)).toEqual([1, 2, 1, 1, 1, 3]);
    expect(steps.flat().map((e) => e.id)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('runs that change nothing, and the visible range (§4.h.1)', () => {
  it('runs nothing for the same bars, handing over an empty change', async () => {
    const runs: string[] = [];
    const c = await controller('//@version=6\nindicator("T")\nplot(close)', history(3), {
      engine: { observeRun: (id) => runs.push(id) },
    });
    await c.run(AFTER);
    const again = await c.run(AFTER + 1);
    expect(runs).toEqual(['i']);
    expect(again.result.delta).toMatchObject({ series: [], drawings: [], removed: [] });
    expect(again.result.delta.base).toBe(again.result.delta.rev);
    expect(again.result.rebuilt).toBe(false);
  });

  it('rebuilds a script that reads the visible range when the range moves, and no other', async () => {
    const reads = '//@version=6\nindicator("T")\nplot(chart.left_visible_bar_time, "left")';
    const runs: string[] = [];
    const engine = createPineTsEngine({ observeRun: (id) => runs.push(id) });
    await engine.createFeed('chart', SYMBOL, toBarBlock(history(5)));
    await engine.createInstance('reads', spec(reads, { visibleRange: [MINUTE, 3 * MINUTE] }));
    await engine.createInstance('blind', spec('//@version=6\nindicator("T")\nplot(close)'));
    const store = new PineOutputStore();
    const first = output(await engine.run('reads', { nowMs: AFTER }), store);
    expect(lastValue(first.snapshot.plots[0]?.values)).toBe(MINUTE);
    const moved = output(
      await engine.run('reads', { nowMs: AFTER, visibleRange: [2 * MINUTE, 4 * MINUTE] }),
      store,
    );
    expect(moved.result.rebuilt).toBe(true);
    expect(lastValue(moved.snapshot.plots[0]?.values)).toBe(2 * MINUTE);
    // An omitted range keeps the last one: nothing to do.
    output(await engine.run('reads', { nowMs: AFTER }), store);
    await engine.run('blind', { nowMs: AFTER });
    await engine.run('blind', { nowMs: AFTER, visibleRange: [0, MINUTE] });
    expect(runs).toEqual(['reads', 'reads', 'blind']);
  });
});

describe('the run the decision calls for', () => {
  it('clears the once-per-bar ledger on a rebuild, and only then', async () => {
    const source = '//@version=6\nindicator("T")\nalert("once", alert.freq_once_per_bar)';
    const forming = { ...bar(3 * MINUTE, 13), closeTime: UNCONFIRMED_CLOSE_TIME };
    const c = await controller(source, [...history(3), forming]);
    const first = await c.run(3 * MINUTE + 1_000);
    expect(first.result.alerts.map((a) => a.message)).toEqual(['once']);
    const tick = await c.update([...history(3), { ...forming, close: 14 }], 3 * MINUTE + 2_000);
    expect(tick.result.alerts).toEqual([]);
    // Older bars arrive: everything runs again, and the forming bar's alert counts anew.
    await c.engine.prependFeed('chart', toBarBlock([bar(-MINUTE, 9)]));
    const rebuilt = await c.run(3 * MINUTE + 3_000);
    expect(rebuilt.result.rebuilt).toBe(true);
    expect(rebuilt.result.alerts.map((a) => a.message)).toEqual(['once']);
  });

  it('does not run a strategy that skips ticks on a tick, and runs it at the close', async () => {
    const runs: string[] = [];
    const forming = { ...bar(3 * MINUTE, 13), closeTime: UNCONFIRMED_CLOSE_TIME };
    const c = await controller(
      '//@version=6\nstrategy("T", calc_on_every_tick = false)\nplot(close)',
      [...history(3), forming],
      { engine: { observeRun: (id) => runs.push(id) } },
    );
    await c.run(3 * MINUTE + 1_000);
    const tick = await c.update([...history(3), { ...forming, close: 14 }], 3 * MINUTE + 2_000);
    expect(runs).toEqual(['i']);
    expect(tick.result.delta.base).toBe(tick.result.delta.rev);
    const closed = await c.update([...history(3), bar(3 * MINUTE, 14)], 5 * MINUTE);
    expect(runs).toEqual(['i', 'i']);
    expect(lastValue(closed.snapshot.plots[0]?.values)).toBe(14);
  });

  it('starts over after a failed tick, ending where a fresh run ends', async () => {
    const source = [
      '//@version=6',
      'indicator("T")',
      'total = ta.cum(close)',
      'var int bars = 0',
      'bars += 1',
      'if barstate.isrealtime and close > 12',
      '    runtime.error("late")',
      'plot(total, "total")',
      'plot(bars, "bars")',
    ].join('\n');
    const forming = (close: number) => ({
      ...bar(3 * MINUTE, close),
      closeTime: UNCONFIRMED_CLOSE_TIME,
    });
    const c = await controller(source, [...history(3), forming(11)]);
    await c.run(3 * MINUTE + 1_000);
    await c.update([...history(3), forming(13)], 3 * MINUTE + 2_000);
    const back = await c.update([...history(3), forming(11.5)], 3 * MINUTE + 3_000);
    const fresh = await controller(source, [...history(3), forming(11.5)]);
    const expected = await fresh.run(3 * MINUTE + 3_000);
    expect(back.snapshot).toEqual(expected.snapshot);
  });
});

describe('the chart accuracy review', () => {
  const HOUR = 3_600_000;

  /** An hourly bar, flat at `close`; open until its close unless `forming`. */
  function hourly(index: number, close: number, forming = false): Candle {
    return {
      openTime: index * HOUR,
      closeTime: forming ? UNCONFIRMED_CLOSE_TIME : (index + 1) * HOUR,
      open: close,
      high: close,
      low: close,
      close,
      volume: 1,
    };
  }

  /** ETH's hourly candles, which a test changes between runs; every call is counted. */
  function ethSource(closes: number[]) {
    const source = {
      calls: 0,
      closes,
      async candles(request: { readonly symbol: string }): Promise<Float64Array | null> {
        source.calls += 1;
        if (!request.symbol.endsWith('ETHUSDT')) return null;
        return toBarBlock(source.closes.map((close, i) => hourly(i, close)));
      },
    };
    return source;
  }

  const SECURITY =
    '//@version=6\nindicator("security", overlay=true)\nplot(request.security("ETHUSDT", "60", close))';

  it('R2: a tick after the request.security data changed ends where a fresh run ends', async () => {
    const btc = (last: number) => [
      ...Array.from({ length: 19 }, (_, i) => hourly(i, 100)),
      hourly(19, last, true),
    ];
    const eth = ethSource(Array.from({ length: 20 }, () => 10));
    const clock = 19 * HOUR + 30 * MINUTE;
    const live = await controller(SECURITY, btc(100), { engine: { security: eth } });
    const initial = await live.run(clock);
    expect(plotValues(initial.snapshot).slice(-3)).toEqual([10, 10, 10]);

    eth.closes = [...eth.closes.slice(0, 19), 20];
    const calls = eth.calls;
    const ticked = await live.update(btc(101), clock + MINUTE);
    expect(eth.calls).toBeGreaterThan(calls);

    const fresh = await controller(SECURITY, btc(101), { engine: { security: eth } });
    const expected = await fresh.run(clock + MINUTE);
    expect(plotValues(expected.snapshot).slice(-3)).toEqual([10, 10, 20]);
    expect(plotValues(ticked.snapshot)).toEqual(plotValues(expected.snapshot));
    expect(ticked.result.rebuilt).toBe(false);
  });

  it('R2: ticks whose request.security data stays the same run at the tail', async () => {
    const contexts: unknown[] = [];
    const btc = (last: number) => [
      ...Array.from({ length: 19 }, (_, i) => hourly(i, 100)),
      hourly(19, last, true),
    ];
    const eth = ethSource(Array.from({ length: 20 }, () => 10));
    const clock = 19 * HOUR + 30 * MINUTE;
    const live = await controller(SECURITY, btc(100), {
      engine: { security: eth, observeRun: (_id, ctx) => contexts.push(ctx) },
    });
    await live.run(clock);
    await live.update(btc(101), clock + MINUTE);
    await live.update(btc(102), clock + 2 * MINUTE);
    // `updateTail` brings the same context forward; a full run makes a new one.
    expect(contexts).toHaveLength(3);
    expect(new Set(contexts).size).toBe(1);
  });

  it('R2: live ticks over changing main and secondary candles end where a fresh run ends', async () => {
    const steps: { readonly btc: Candle[]; readonly eth: number[]; readonly nowMs: number }[] = [];
    const base = Array.from({ length: 19 }, (_, i) => hourly(i, 100 + i));
    const ethBase = Array.from({ length: 19 }, (_, i) => 10 + i);
    const at = (minutes: number) => 19 * HOUR + minutes * MINUTE;
    steps.push({ btc: [...base, hourly(19, 120, true)], eth: ethBase, nowMs: at(1) });
    steps.push({ btc: [...base, hourly(19, 121, true)], eth: ethBase, nowMs: at(2) });
    steps.push({ btc: [...base, hourly(19, 122, true)], eth: [...ethBase, 50], nowMs: at(3) });
    steps.push({ btc: [...base, hourly(19, 123, true)], eth: [...ethBase, 50], nowMs: at(4) });
    steps.push({ btc: [...base, hourly(19, 124, true)], eth: [...ethBase, 60], nowMs: at(5) });
    steps.push({ btc: [...base, hourly(19, 125)], eth: [...ethBase, 60], nowMs: 20 * HOUR });
    steps.push({
      btc: [...base, hourly(19, 125), hourly(20, 126, true)],
      eth: [...ethBase, 60, 70],
      nowMs: 20 * HOUR + MINUTE,
    });
    const source = [
      '//@version=6',
      'indicator("security", overlay=true)',
      'eth = request.security("ETHUSDT", "60", close)',
      'var float seen = 0',
      'seen += nz(eth)',
      'plot(eth, "eth")',
      'plot(seen, "seen")',
      'plot(close + nz(eth), "sum")',
    ].join('\n');
    const first = steps[0] as (typeof steps)[number];
    const eth = ethSource(first.eth);
    const live = await controller(source, first.btc, { engine: { security: eth } });
    let last = await live.run(first.nowMs);
    for (const step of steps.slice(1)) {
      eth.closes = step.eth;
      last = await live.update(step.btc, step.nowMs);
      const fresh = await controller(source, step.btc, {
        engine: { security: ethSource(step.eth) },
      });
      const expected = await fresh.run(step.nowMs);
      expect(last.snapshot.plots).toEqual(expected.snapshot.plots);
    }
    expect(plotValues(last.snapshot, 0).slice(-2)).toEqual([60, 70]);
  });
});

describe('the second charts review', () => {
  const HOUR = 3_600_000;

  /** An hourly bar, flat at `close`; open until its close unless `forming`. */
  function hourly(index: number, close: number, forming = false): Candle {
    return {
      openTime: index * HOUR,
      closeTime: forming ? UNCONFIRMED_CLOSE_TIME : (index + 1) * HOUR - 1,
      open: close,
      high: close,
      low: close,
      close,
      volume: 1,
    };
  }

  it('R15: a tick whose request.security data changed at its tail stays a tick, and ends where a fresh run ends', async () => {
    const source = [
      '//@version=6',
      'indicator("security", overlay=true)',
      'eth = request.security("ETHUSDT", "60", close)',
      'var float seen = 0',
      'seen += nz(eth)',
      'plot(eth, "eth")',
      'plot(seen, "seen")',
    ].join('\n');
    let ethCloses = Array.from({ length: 19 }, (_, i) => 10 + i);
    const eth = {
      calls: 0,
      async candles(request: { readonly symbol: string }): Promise<Float64Array | null> {
        eth.calls += 1;
        return request.symbol.endsWith('ETHUSDT')
          ? toBarBlock(ethCloses.map((close, i) => hourly(i, close)))
          : null;
      },
    };
    const contexts = new Set<unknown>();
    const btc = (last: number) => [
      ...Array.from({ length: 19 }, (_, i) => hourly(i, 100 + i)),
      hourly(19, last, true),
    ];
    const at = (minutes: number) => 19 * HOUR + minutes * MINUTE;
    const live = await controller(source, btc(120), {
      engine: { security: eth, observeRun: (_id, ctx) => contexts.add(ctx) },
    });
    await live.run(at(1));
    // ETH's forming hour comes, then moves twice; BTC ticks each time.
    for (const [step, closes] of [
      [...ethCloses, 50],
      [...ethCloses, 55],
      [...ethCloses, 60],
    ].entries()) {
      ethCloses = closes;
      const calls = eth.calls;
      const ticked = await live.update(btc(121 + step), at(2 + step));
      expect(eth.calls).toBeGreaterThan(calls);
      expect(ticked.result.rebuilt).toBe(false);
      const fresh = await controller(source, btc(121 + step), { engine: { security: eth } });
      const expected = await fresh.run(at(2 + step));
      expect(ticked.snapshot.plots).toEqual(expected.snapshot.plots);
    }
    expect(plotValues((await live.run(at(5))).snapshot, 0).at(-1)).toBe(60);
    // Every tick brought the one context forward: none ran the script in full again.
    expect(contexts.size).toBe(1);
  });

  it('R15: data that moves between the recheck and the tick’s own read runs the script in full, as R2 did', async () => {
    const source = [
      '//@version=6',
      'indicator("moving", overlay=true)',
      'plot(request.security("ETHUSDT", "60", close))',
    ].join('\n');
    const before = Array.from({ length: 20 }, (_, i) => hourly(i, 10 + i));
    // An older hour revised: no change at the tail.
    const revised = before.map((bar, i) => (i === 5 ? { ...bar, close: 99 } : bar));
    let calls = 0;
    const eth = {
      async candles(): Promise<Float64Array | null> {
        calls += 1;
        // The full run and the recheck before the tick read the hours as they were; the tick's
        // own read, a moment on, the revision.
        return toBarBlock(calls <= 2 ? before : revised);
      },
    };
    const btc = (close: number) => [
      ...Array.from({ length: 19 }, (_, i) => hourly(i, 100 + i)),
      hourly(19, close, true),
    ];
    const contexts = new Set<unknown>();
    const live = await controller(source, btc(100), {
      engine: { security: eth, observeRun: (_id, ctx) => contexts.add(ctx) },
    });
    await live.run(19 * HOUR + MINUTE);
    const ticked = await live.update(btc(101), 19 * HOUR + 2 * MINUTE);
    const fresh = await controller(source, btc(101), {
      engine: { security: { candles: async () => toBarBlock(revised) } },
    });
    const expected = await fresh.run(19 * HOUR + 2 * MINUTE);
    expect(plotValues(expected.snapshot)[5]).toBe(99);
    expect(ticked.snapshot.plots).toEqual(expected.snapshot.plots);
    expect(contexts.size).toBe(2);
  });

  it('R15: ticks over moving request.security data never run out of request contexts', async () => {
    const source = [
      '//@version=6',
      'indicator("many", overlay=true)',
      'plot(request.security("ETHUSDT", "60", close))',
    ].join('\n');
    let last = 50;
    const eth = {
      async candles(): Promise<Float64Array | null> {
        return toBarBlock([
          ...Array.from({ length: 19 }, (_, i) => hourly(i, 10 + i)),
          hourly(19, last),
        ]);
      },
    };
    const btc = (close: number) => [
      ...Array.from({ length: 19 }, (_, i) => hourly(i, 100 + i)),
      hourly(19, close, true),
    ];
    const contexts = new Set<unknown>();
    const live = await controller(source, btc(100), {
      engine: { security: eth, observeRun: (_id, ctx) => contexts.add(ctx) },
    });
    await live.run(19 * HOUR + 1_000);
    // More ticks than PineTS lets one run make request contexts (40): each makes its own again.
    for (let tick = 1; tick <= 45; tick += 1) {
      last = 50 + tick;
      const ticked = await live.update(btc(100 + tick), 19 * HOUR + 1_000 + tick);
      expect(ticked.result.rebuilt).toBe(false);
      expect(ticked.result.error).toBeNull();
      expect(plotValues(ticked.snapshot).at(-1)).toBe(last);
    }
    expect(contexts.size).toBe(1);
  });

  it('R15: request.security of the chart’s own market at a higher timeframe moves with the chart’s ticks', async () => {
    const source = [
      '//@version=6',
      'indicator("4h", overlay=true)',
      'plot(request.security(syminfo.tickerid, "240", close))',
    ].join('\n');
    // The source's own 4h candles, which a stale cache would hand over: flat at 1.
    const rest = {
      calls: 0,
      async candles(): Promise<Float64Array | null> {
        rest.calls += 1;
        return toBarBlock(
          Array.from({ length: 30 }, (_, i) => ({
            ...hourly(0, 1),
            openTime: (i - 25) * 4 * HOUR,
            closeTime: (i - 24) * 4 * HOUR - 1,
          })),
        );
      },
    };
    const btc = (last: number) => [
      ...Array.from({ length: 19 }, (_, i) => hourly(i, 100 + i)),
      hourly(19, last, true),
    ];
    const contexts = new Set<unknown>();
    const live = await controller(source, btc(120), {
      engine: { security: rest, observeRun: (_id, ctx) => contexts.add(ctx) },
    });
    const first = await live.run(19 * HOUR + MINUTE);
    // The forming 4h bar is the chart's own hours 16 to 19: its close is the forming hour's.
    expect(plotValues(first.snapshot).at(-1)).toBe(120);
    const ticked = await live.update(btc(125), 19 * HOUR + 2 * MINUTE);
    expect(plotValues(ticked.snapshot).at(-1)).toBe(125);
    expect(ticked.result.rebuilt).toBe(false);
    const fresh = await controller(source, btc(125), { engine: { security: rest } });
    const expected = await fresh.run(19 * HOUR + 2 * MINUTE);
    expect(ticked.snapshot.plots).toEqual(expected.snapshot.plots);
    expect(contexts.size).toBe(1);
  });

  it('R15: a script that reads its secondary data ahead runs in full when it changes, as before', async () => {
    const source = [
      '//@version=6',
      'indicator("ahead", overlay=true)',
      'plot(request.security("ETHUSDT", "60", close, lookahead = barmerge.lookahead_on))',
    ].join('\n');
    let ethCloses = Array.from({ length: 20 }, () => 10);
    const eth = {
      async candles(): Promise<Float64Array | null> {
        return toBarBlock(ethCloses.map((close, i) => hourly(i, close, i === 19)));
      },
    };
    const contexts = new Set<unknown>();
    const btc = (last: number) => [
      ...Array.from({ length: 19 }, (_, i) => hourly(i, 100)),
      hourly(19, last, true),
    ];
    const live = await controller(source, btc(100), {
      engine: { security: eth, observeRun: (_id, ctx) => contexts.add(ctx) },
    });
    await live.run(19 * HOUR + MINUTE);
    ethCloses = [...ethCloses.slice(0, 19), 20];
    const ticked = await live.update(btc(101), 19 * HOUR + 2 * MINUTE);
    const fresh = await controller(source, btc(101), { engine: { security: eth } });
    const expected = await fresh.run(19 * HOUR + 2 * MINUTE);
    expect(ticked.snapshot.plots).toEqual(expected.snapshot.plots);
    expect(contexts.size).toBe(2);
  });
});
