import { CHART_THEME_DARK } from '@md/protocol/pine';
import type { Context } from 'pinets';
import { describe, expect, it } from 'vitest';
import { barHook, beginRun, DrawingLimitExceeded, type HookState, restoreParams } from './hook.ts';
import { createDrawingIds, MAX_DRAWINGS_PER_BAR } from './ids.ts';

function state(): HookState {
  return {
    nowMs: 0,
    realtime: new Set(),
    seen: new Set(),
    ids: createDrawingIds(),
    lastMain: null,
    theme: CHART_THEME_DARK,
    chart: 'standard',
  };
}

/** A main context on bar 0 of 1, with one label helper. */
function fakeContext(labels: object[], params: Record<string, unknown> = {}): Context {
  return {
    idx: 0,
    length: 1,
    isSecondaryContext: false,
    pine: { chart: {}, log: {} },
    params,
    marketData: [{ openTime: 0, closeTime: 59_999 }],
    _drawingHelpers: [{ _labels: labels }],
  } as unknown as Context;
}

/** Runs `bar` as PineTS runs a script on a bar: between the hook's two calls. */
function runBar(state: HookState, ctx: Context, bar: () => void = () => undefined): void {
  const hook = barHook(state);
  hook.beforeBar(ctx);
  bar();
  hook.afterBar(ctx);
}

describe('barHook', () => {
  it('stops a bar that makes more drawings of one kind than an id can number', () => {
    const hook = state();
    const labels: object[] = [];
    expect(() =>
      runBar(hook, fakeContext(labels), () => {
        // The bar has made its quota already, then makes one more.
        hook.ids.made.label.set(0, MAX_DRAWINGS_PER_BAR);
        labels.push({ id: 1, _createdAtBar: 0 });
      }),
    ).toThrow(DrawingLimitExceeded);
  });

  it('numbers the drawings a bar makes, and keeps the context it saw last', () => {
    const hook = state();
    const labels: object[] = [];
    const ctx = fakeContext(labels);
    runBar(hook, ctx, () => {
      labels.push({ id: 41, _createdAtBar: 0 });
    });
    expect(hook.ids.ids.label.get(41)).toBe(0);
    expect(hook.lastMain).toBe(ctx);
  });

  it('numbers a bar that runs again (a tick) as it numbered it the first time', () => {
    const hook = state();
    const labels: { id: number; _createdAtBar: number }[] = [];
    const ctx = fakeContext(labels);
    runBar(hook, ctx, () => {
      labels.push({ id: 41, _createdAtBar: 0 });
    });
    // The tick rolls the bar's label back, and the bar makes it again under a new PineTS id.
    runBar(hook, ctx, () => {
      labels.splice(0, labels.length, { id: 42, _createdAtBar: 0 });
    });
    expect(hook.ids.ids.label.get(42)).toBe(0);
    expect(hook.ids.ids.label.has(41)).toBe(false);
  });

  it('installs the bar state, timenow, the chart and silent logs once per context', () => {
    const hook = { ...state(), nowMs: 1_234 };
    const ctx = fakeContext([]);
    runBar(hook, ctx);
    const pine = ctx.pine as unknown as {
      barstate: { readonly isfirst: boolean };
      timenow: number;
      chart: { readonly bg_color: string; readonly is_standard: boolean };
      log: { info: () => void };
    };
    const installed = pine.barstate;
    expect(installed.isfirst).toBe(true);
    expect(pine.timenow).toBe(1_234);
    expect(pine.chart.bg_color).toMatch(/^#[0-9A-F]{8}$/);
    expect(pine.chart.is_standard).toBe(true);
    expect(pine.log.info()).toBeUndefined();
    runBar(hook, ctx);
    expect(pine.barstate).toBe(installed);
    // Another context gets its own.
    const other = fakeContext([]);
    runBar(hook, other);
    expect((other.pine as unknown as { barstate: unknown }).barstate).not.toBe(installed);
  });

  it('keeps ctx.params as it stands before the last bar, for restoreParams', () => {
    const series = [1, 2, 3];
    const params: Record<string, unknown> = { s: series, flag: true };
    const ctx = fakeContext([], params);
    runBar(state(), ctx, () => {
      series.push(4);
      series[2] = 30;
      params.made = [9];
    });
    restoreParams(ctx);
    expect(params).toEqual({ s: [1, 2, 3], flag: true });
  });

  it('keeps no restore point on a bar before the last', () => {
    const series = [1, 2];
    const ctx = { ...fakeContext([], { s: series }), idx: 0, length: 2 } as unknown as Context;
    runBar(state(), ctx, () => {
      series.push(3);
    });
    restoreParams(ctx);
    expect(series).toEqual([1, 2, 3]);
  });
});

describe('the chart accuracy review', () => {
  /**
   * A main context over `count` one-minute bars whose market data counts the bars read, and a
   * script that reads `barstate.islastconfirmedhistory` on every bar.
   */
  function readsOver(count: number, realtime: ReadonlySet<number>) {
    const bars = Array.from({ length: count }, (_, i) => ({
      openTime: i * 60_000,
      closeTime: (i + 1) * 60_000,
    }));
    let reads = 0;
    const marketData = new Proxy(bars, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^[0-9]+$/.test(key)) reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    const ctx = {
      idx: 0,
      length: count,
      isSecondaryContext: false,
      pine: { chart: {}, log: {} },
      params: {},
      marketData,
      _drawingHelpers: [],
    } as unknown as Context & { idx: number };
    const hook = { ...state(), realtime };
    const confirmed: number[] = [];
    for (let i = 0; i < count; i += 1) {
      ctx.idx = i;
      runBar(hook, ctx, () => {
        const barstate = ctx.pine.barstate as { readonly islastconfirmedhistory: boolean };
        if (barstate.islastconfirmedhistory) confirmed.push(ctx.idx);
      });
    }
    return { reads, confirmed };
  }

  it('R6: islastconfirmedhistory reads the market data a bounded number of times per bar', () => {
    for (const count of [100, 200, 400]) {
      const none = readsOver(count, new Set());
      expect(none.confirmed).toEqual([count - 1]);
      expect(none.reads).toBeLessThanOrEqual(2 * count);
      const lastLive = readsOver(count, new Set([(count - 1) * 60_000]));
      expect(lastLive.confirmed).toEqual([count - 2]);
      expect(lastLive.reads).toBeLessThanOrEqual(3 * count);
    }
  });

  it('R6: the first realtime bar is found again when the realtime set or the bars change', () => {
    const minute = (i: number) => ({ openTime: i * 60_000, closeTime: (i + 1) * 60_000 });
    const bars = [minute(0), minute(1), minute(2)];
    const ctx = {
      idx: 1,
      length: 3,
      isSecondaryContext: false,
      pine: { chart: {}, log: {} },
      params: {},
      marketData: bars,
      _drawingHelpers: [],
    } as unknown as Context & { idx: number; length: number };
    const hook = state();
    const lastConfirmed = (idx: number): boolean => {
      ctx.idx = idx;
      runBar(hook, ctx);
      return (ctx.pine.barstate as { readonly islastconfirmedhistory: boolean })
        .islastconfirmedhistory;
    };
    // No realtime bar: the last bar is the last confirmed one.
    expect(lastConfirmed(1)).toBe(false);
    expect(lastConfirmed(2)).toBe(true);
    // The next run has bar 2 live: bar 1 is the last confirmed one.
    beginRun(hook, { ...hook, realtime: new Set([2 * 60_000]) });
    expect(lastConfirmed(1)).toBe(true);
    expect(lastConfirmed(2)).toBe(false);
    // A run whose live bar 3 is not among the bars yet; then it arrives within the run.
    beginRun(hook, { ...hook, realtime: new Set([3 * 60_000]) });
    expect(lastConfirmed(2)).toBe(true);
    bars.push(minute(3));
    ctx.length = 4;
    expect(lastConfirmed(1)).toBe(false);
    expect(lastConfirmed(2)).toBe(true);
    expect(lastConfirmed(3)).toBe(false);
    // As many other bars take their place, bar 3 now at index 2.
    const others = [minute(1), minute(2), minute(3), minute(4)];
    (ctx as unknown as { marketData: unknown[] }).marketData = others;
    expect(lastConfirmed(1)).toBe(true);
    expect(lastConfirmed(2)).toBe(false);
  });
});
