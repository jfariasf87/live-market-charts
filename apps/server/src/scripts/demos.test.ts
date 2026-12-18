import { PineOutputStore } from '@md/pine-bridge/output-store';
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import {
  CHART_THEME_DARK,
  type InputValues,
  type PineAlertEvent,
  type SecurityDataSource,
  type SecurityRequest,
  type SymbolInfo,
} from '@md/protocol/pine';
import { SyntheticSecurityData, syntheticBars, toBarBlock } from '@md/testkit/candles';
import { Indicator, type IProvider, type Kline, PineTS } from 'pinets';
import { describe, expect, it } from 'vitest';
import { DEMO_SCRIPTS, type DemoScript } from './demos.ts';
import { expectNear, runOnPineTs } from './test/pinets.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};

function demoByName(name: string): DemoScript {
  const found = DEMO_SCRIPTS.find((demo) => demo.name === name);
  if (found === undefined) {
    throw new Error(`Missing demo script: ${name}`);
  }
  return found;
}

function klineOf(candle: Candle): Kline {
  return {
    openTime: candle.openTime,
    closeTime: candle.closeTime,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
    quoteAssetVolume: 0,
    numberOfTrades: 0,
    takerBuyBaseAssetVolume: 0,
    takerBuyQuoteAssetVolume: 0,
    ignore: 0,
  };
}

/** Reference SMA matching Pine's `ta.sma`. */
function refSma(values: readonly (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = length - 1; i < values.length; i += 1) {
    let sum = 0;
    let ok = true;
    for (let j = i - length + 1; j <= i; j += 1) {
      const v = values[j];
      if (v === null || v === undefined || !Number.isFinite(v)) {
        ok = false;
        break;
      }
      sum += v;
    }
    if (ok) out[i] = sum / length;
  }
  return out;
}

/** Reference population standard deviation matching Pine's `ta.stdev`. */
function refStdev(values: readonly number[], length: number): (number | null)[] {
  const mean = refSma(values, length);
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = length - 1; i < values.length; i += 1) {
    const m = mean[i];
    if (m === null || m === undefined) continue;
    let sumSq = 0;
    for (let j = i - length + 1; j <= i; j += 1) {
      const d = (values[j] ?? 0) - m;
      sumSq += d * d;
    }
    out[i] = Math.sqrt(sumSq / length);
  }
  return out;
}

/** Reference EMA matching Pine's `ta.ema` (seeds with SMA of the first `length` finite values). */
function refEma(values: readonly (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  const alpha = 2 / (length + 1);
  let seedSum = 0;
  let seedCount = 0;
  let prev: number | null = null;

  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v === null || v === undefined || !Number.isFinite(v)) {
      continue;
    }
    if (prev === null) {
      seedSum += v;
      seedCount += 1;
      if (seedCount === length) {
        prev = seedSum / length;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

/** Reference Wilder's RMA matching Pine's `ta.rma`. */
function refRma(values: readonly (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  const alpha = 1 / length;
  let seedSum = 0;
  let seedCount = 0;
  let prev: number | null = null;

  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v === null || v === undefined || !Number.isFinite(v)) {
      continue;
    }
    if (prev === null) {
      seedSum += v;
      seedCount += 1;
      if (seedCount === length) {
        prev = seedSum / length;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

/** Reference Wilder's RSI matching Pine's `ta.rsi`. */
function refRsi(values: readonly number[], length: number): (number | null)[] {
  const gains: (number | null)[] = [null];
  const losses: (number | null)[] = [null];
  for (let i = 1; i < values.length; i += 1) {
    const diff = (values[i] ?? 0) - (values[i - 1] ?? 0);
    gains.push(Math.max(diff, 0));
    losses.push(Math.max(-diff, 0));
  }
  const avgGain = refRma(gains, length);
  const avgLoss = refRma(losses, length);
  return values.map((_, i) => {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (g === null || g === undefined || l === null || l === undefined) return null;
    if (l === 0) return 100;
    if (g === 0) return 0;
    return 100 - 100 / (1 + g / l);
  });
}

function plotValues(values: Float64Array): (number | null)[] {
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

/**
 * Builds daily bars aligned to `hourlyBars[0].openTime` (matching `SyntheticSecurityData`'s grid),
 * with 40 warmup days before bar 0 so a 20-day EMA is defined across the full hourly series.
 */
function buildDailyBarsFor(hourlyBars: readonly Candle[]): Candle[] {
  const first = hourlyBars[0];
  if (first === undefined) return [];
  const origin = first.openTime;

  const warmupDays = 40;
  const daily: Candle[] = [];
  for (let d = warmupDays; d >= 1; d -= 1) {
    const openTime = origin - d * DAY_MS;
    const base = 95 + Math.sin(d * 0.4) * 5;
    daily.push({
      openTime,
      closeTime: openTime + DAY_MS,
      open: base,
      high: base + 2,
      low: base - 2,
      close: base + 0.5,
      volume: 10_000,
    });
  }

  for (let start = 0; start < hourlyBars.length; start += 24) {
    const group = hourlyBars.slice(start, start + 24);
    const groupFirst = group[0];
    const groupLast = group.at(-1);
    if (groupFirst === undefined || groupLast === undefined) continue;
    daily.push({
      openTime: groupFirst.openTime,
      closeTime: groupFirst.openTime + DAY_MS,
      open: groupFirst.open,
      high: Math.max(...group.map((b) => b.high)),
      low: Math.min(...group.map((b) => b.low)),
      close: groupLast.close,
      volume: group.reduce((sum, b) => sum + b.volume, 0),
    });
  }
  return daily;
}

async function runOnEngine(
  source: string,
  candles: readonly Candle[],
  options: {
    readonly security?: SecurityDataSource;
    readonly inputs?: InputValues;
    readonly alertMode?: boolean;
  } = {},
) {
  const engine = createPineTsEngine({ security: options.security });
  await engine.createFeed('feed', SYMBOL, toBarBlock(candles));
  try {
    const created = await engine.createInstance('inst', {
      feed: 'feed',
      source,
      inputs: options.inputs ?? {},
      theme: CHART_THEME_DARK,
      alertMode: options.alertMode ?? false,
      logs: false,
      styleOverrides: {},
      visibleRange: null,
    });
    expect(created.kind).toBe('created');
    const lastClose = candles.at(-1)?.closeTime ?? 0;
    const result = await engine.run('inst', { nowMs: lastClose });
    expect(result.kind).toBe('output');
    if (result.kind !== 'output') {
      throw new Error(`unexpected run result: ${result.kind}`);
    }
    const store = new PineOutputStore();
    expect(store.apply(result.delta).kind).toBe('applied');
    if (store.output === null) {
      throw new Error('output store remained empty');
    }
    return {
      output: store.output,
      error: result.error,
      alerts: result.alerts,
    };
  } finally {
    await engine.dropInstance('inst');
    await engine.dropFeed('feed');
  }
}

/**
 * Replays `candles` through the adapter with `alertMode: true`, starting with `warmupCount`
 * historical bars and then streaming each remaining bar as forming (unconfirmed) followed by
 * closed.
 */
async function streamAlertsOnEngine(
  source: string,
  candles: readonly Candle[],
  warmupCount: number,
  inputs: InputValues = {},
): Promise<{ forming: PineAlertEvent[]; closed: PineAlertEvent[] }> {
  const engine = createPineTsEngine();
  const initial = candles.slice(0, warmupCount);
  await engine.createFeed('feed', SYMBOL, toBarBlock(initial));
  const forming: PineAlertEvent[] = [];
  const closed: PineAlertEvent[] = [];
  try {
    const created = await engine.createInstance('inst', {
      feed: 'feed',
      source,
      inputs,
      theme: CHART_THEME_DARK,
      alertMode: true,
      logs: false,
      styleOverrides: {},
      visibleRange: null,
    });
    expect(created.kind).toBe('created');

    const initialClose = initial.at(-1)?.closeTime ?? 0;
    const firstRun = await engine.run('inst', { nowMs: initialClose });
    expect(firstRun.kind).toBe('output');
    if (firstRun.kind === 'output') {
      expect(firstRun.error).toBeNull();
    }

    for (let i = warmupCount; i < candles.length; i += 1) {
      const bar = candles[i];
      if (bar === undefined) continue;
      // Forming tick of bar i.
      await engine.spliceFeed(
        'feed',
        i,
        toBarBlock([{ ...bar, closeTime: UNCONFIRMED_CLOSE_TIME }]),
      );
      const formingRes = await engine.run('inst', { nowMs: bar.openTime + 1_000 });
      expect(formingRes.kind).toBe('output');
      if (formingRes.kind === 'output') {
        expect(formingRes.error).toBeNull();
        forming.push(...formingRes.alerts);
      }

      // Confirmed close of bar i.
      await engine.spliceFeed('feed', i, toBarBlock([bar]));
      const closedRes = await engine.run('inst', { nowMs: bar.closeTime });
      expect(closedRes.kind).toBe('output');
      if (closedRes.kind === 'output') {
        expect(closedRes.error).toBeNull();
        closed.push(...closedRes.alerts);
      }
    }
    return { forming, closed };
  } finally {
    await engine.dropInstance('inst');
    await engine.dropFeed('feed');
  }
}

function createTestProvider(
  candles: readonly Candle[],
  options: {
    readonly dailyCandles?: readonly Candle[];
    readonly onRequest?: (timeframe: string) => void;
  } = {},
): IProvider {
  return {
    async getMarketData(_tickerId: string, timeframe: string) {
      options.onRequest?.(timeframe);
      if (options.dailyCandles !== undefined && (timeframe === 'D' || timeframe === '1D')) {
        return options.dailyCandles.map(klineOf);
      }
      return candles.map(klineOf);
    },
    async getSymbolInfo(tickerId: string) {
      return {
        ticker: 'BTCUSDT',
        tickerid: tickerId,
        prefix: 'BINANCE',
        type: 'crypto',
        currency: 'USD',
        basecurrency: 'BTC',
        timezone: 'Etc/UTC',
        session: '24x7',
        mintick: 0.01,
        pricescale: 100,
        minmove: 1,
        pointvalue: 1,
      } as Awaited<ReturnType<IProvider['getSymbolInfo']>>;
    },
  };
}

/** Runs `source` on PineTS with `setAlertMode('all')` so alerts on every bar are recorded. */
async function runOnPineTsAllAlerts(
  source: string,
  candles: readonly Candle[],
  inputs: Readonly<Record<string, unknown>> = {},
) {
  const indicator = new Indicator(source, { ...inputs });
  const pine = new PineTS(createTestProvider(candles), 'BINANCE:BTCUSDT', '60');
  pine.setMaxLoops(100_000);
  pine.setAlertMode('all');
  return pine.run(indicator);
}

interface PineTsPlotLike {
  readonly _callsiteId?: string;
  readonly title?: string;
  readonly data?: readonly {
    readonly value?: unknown;
    readonly options?: { readonly color?: unknown };
  }[];
}

/** Extracts per-bar background presence (true when shaded) from a PineTS `ctx.plots`. */
function pineTsBackgroundFlags(plots: Record<string, PineTsPlotLike>): boolean[] {
  const bg = Object.values(plots).find((plot) => (plot._callsiteId ?? '').startsWith('bgcolor#'));
  expect(bg, 'PineTS bgcolor plot').toBeDefined();
  return (bg?.data ?? []).map((point) => {
    const color = point.options?.color;
    return typeof color === 'string' && color.length > 0 && color !== 'na';
  });
}

describe('Original bundled demo Pine scripts', () => {
  const bars = syntheticBars(400, { spacingMs: HOUR_MS });

  it('every demo compiles with no diagnostics and runs cleanly on PineTS and through the adapter', async () => {
    const security = SyntheticSecurityData.over(bars);
    const engine = createPineTsEngine({ security });

    for (const demo of DEMO_SCRIPTS) {
      const compiled = await engine.compile(demo.source);
      expect(compiled.diagnostics, `${demo.name} diagnostics`).toEqual([]);
      expect(compiled.declaration.scriptType, `${demo.name} scriptType`).toBe(demo.kind);

      const adapterRun = await runOnEngine(demo.source, bars, { security });
      expect(adapterRun.error, `${demo.name} adapter error`).toBeNull();
      expect(adapterRun.output.barCount, `${demo.name} adapter barCount`).toBe(bars.length);

      const pineTsRun = await runOnPineTs(demo.source, bars);
      expect(pineTsRun.interface.title, `${demo.name} PineTS title`).toBe(demo.name);
    }
  }, 60_000);

  it('Bollinger Squeeze matches TypeScript reference bands and shades squeeze bars on both engines', async () => {
    const demo = demoByName('Bollinger Squeeze');
    const closes = bars.map((b) => b.close);
    const expectedBasis = refSma(closes, 20);
    const expectedStdev = refStdev(closes, 20);
    const expectedUpper = expectedBasis.map((b, i) => {
      const s = expectedStdev[i];
      return b !== null && s !== null && s !== undefined ? b + 2 * s : null;
    });
    const expectedLower = expectedBasis.map((b, i) => {
      const s = expectedStdev[i];
      return b !== null && s !== null && s !== undefined ? b - 2 * s : null;
    });

    const adapter = await runOnEngine(demo.source, bars);
    expect(adapter.error).toBeNull();
    const pineTs = await runOnPineTs(demo.source, bars);

    const checkSeries = (title: string, expected: readonly (number | null)[]) => {
      const adapterPlot = adapter.output.plots.find((p) => p.title === title);
      expect(adapterPlot, `adapter ${title}`).toBeDefined();
      const adapterVals = plotValues(adapterPlot?.values ?? new Float64Array());
      const pineTsVals = pineTs.plots.get(title);
      expect(pineTsVals, `PineTS ${title}`).toBeDefined();

      for (let i = 0; i < bars.length; i += 1) {
        expectNear(adapterVals[i] ?? null, expected[i] ?? null, `adapter ${title}[${i}]`);
        expectNear(pineTsVals?.[i] ?? null, expected[i] ?? null, `PineTS ${title}[${i}]`);
      }
    };

    checkSeries('Basis', expectedBasis);
    checkSeries('Upper', expectedUpper);
    checkSeries('Lower', expectedLower);

    // Band fill exists on both engines.
    expect(adapter.output.fills.some((f) => f.title === 'Band fill')).toBe(true);
    expect(pineTs.interface.outputs).toContain('fill:Band fill');

    // Squeeze background appears on at least one bar and not on all bars.
    const adapterBg = adapter.output.backgrounds[0]?.colors;
    expect(adapterBg).toBeDefined();
    const adapterShaded = Array.from(adapterBg ?? []).filter((c) => Number.isFinite(c)).length;
    expect(adapterShaded).toBeGreaterThan(0);
    expect(adapterShaded).toBeLessThan(bars.length);

    const pineTsBg = pineTsBackgroundFlags(pineTs.context.plots as Record<string, PineTsPlotLike>);
    const pineTsShaded = pineTsBg.filter(Boolean).length;
    expect(pineTsShaded).toBeGreaterThan(0);
    expect(pineTsShaded).toBeLessThan(bars.length);
  });

  it('EMA Cross Strategy makes closed trades with stop, target, or cross exits on both engines', async () => {
    const demo = demoByName('EMA Cross Strategy');
    const allowedComments = new Set(['Stop', 'Target', 'Cross exit']);

    const adapter = await runOnEngine(demo.source, bars);
    expect(adapter.error).toBeNull();
    const report = adapter.output.strategy;
    expect(report).not.toBeNull();
    expect(report?.trades.length ?? 0).toBeGreaterThan(0);
    for (const trade of report?.trades ?? []) {
      expect(trade.isLong).toBe(true);
      expect(
        allowedComments.has(trade.exitComment),
        `adapter trade ${trade.id} exitComment=${trade.exitComment} exitId=${trade.exitId}`,
      ).toBe(true);
    }
    // The bracket works on both sides: some trades end at the stop and some at the target.
    const adapterExits = new Set(report?.trades.map((trade) => trade.exitComment));
    expect(adapterExits.has('Stop')).toBe(true);
    expect(adapterExits.has('Target')).toBe(true);

    const pineTs = await runOnPineTs(demo.source, bars);
    const closedTrades = (pineTs.context.strategy?.closedtrades ?? []) as readonly {
      exitId?: string;
      exitComment?: string;
      comment?: string;
      exit_comment?: string;
      exit_id?: string;
      size?: number;
    }[];
    expect(closedTrades.length).toBeGreaterThan(0);
    for (const trade of closedTrades) {
      const comment = trade.exitComment ?? trade.exit_comment ?? trade.comment ?? '';
      const exitId = trade.exitId ?? trade.exit_id ?? '';
      const validExit =
        allowedComments.has(comment) || exitId === 'Stop/Target' || exitId === 'Long';
      expect(
        validExit,
        `PineTS trade exitId=${String(exitId)} exitComment=${String(comment)}`,
      ).toBe(true);
    }
  });

  it('EMA Cross places markers on exact reference cross bars and fires both alert conditions on both engines', async () => {
    const demo = demoByName('EMA Cross');
    const closes = bars.map((b) => b.close);
    const fast = refEma(closes, 12);
    const slow = refEma(closes, 26);

    const expectedBull: number[] = [];
    const expectedBear: number[] = [];
    for (let i = 1; i < bars.length; i += 1) {
      const pf = fast[i - 1];
      const ps = slow[i - 1];
      const cf = fast[i];
      const cs = slow[i];
      if (pf == null || ps == null || cf == null || cs == null) continue;
      if (pf <= ps && cf > cs) expectedBull.push(i);
      if (pf >= ps && cf < cs) expectedBear.push(i);
    }
    expect(expectedBull.length).toBeGreaterThan(0);
    expect(expectedBear.length).toBeGreaterThan(0);

    // Check plots and markers through the adapter.
    const adapter = await runOnEngine(demo.source, bars);
    expect(adapter.error).toBeNull();
    const adapterBull = adapter.output.markers.find((m) => m.title === 'Bullish cross');
    const adapterBear = adapter.output.markers.find((m) => m.title === 'Bearish cross');
    expect(adapterBull).toBeDefined();
    expect(adapterBear).toBeDefined();

    const actualAdapterBull: number[] = [];
    const actualAdapterBear: number[] = [];
    for (let i = 0; i < bars.length; i += 1) {
      if (adapterBull?.values[i] === 1) actualAdapterBull.push(i);
      if (adapterBear?.values[i] === 1) actualAdapterBear.push(i);
    }
    expect(actualAdapterBull).toEqual(expectedBull);
    expect(actualAdapterBear).toEqual(expectedBear);

    // Check alertcondition declarations and live firing through the adapter.
    const engine = createPineTsEngine();
    const compiled = await engine.compile(demo.source);
    expect(compiled.alertSites.filter((s) => s.isCondition).map((s) => s.title)).toEqual([
      'Bullish cross',
      'Bearish cross',
    ]);

    // Replay through the first bullish and first bearish cross as realtime bars.
    const firstCross = Math.min(expectedBull[0] ?? 0, expectedBear[0] ?? 0);
    const secondCross = Math.max(expectedBull[0] ?? 0, expectedBear[0] ?? 0);
    const warmup = Math.max(30, firstCross - 2);
    const slice = bars.slice(0, secondCross + 2);
    const adapterAlerts = await streamAlertsOnEngine(demo.source, slice, warmup);
    const adapterFiredBars = new Set(adapterAlerts.closed.map((a) => a.bar));
    expect(adapterFiredBars.has(expectedBull[0] ?? -1), 'adapter bullish alert fired').toBe(true);
    expect(adapterFiredBars.has(expectedBear[0] ?? -1), 'adapter bearish alert fired').toBe(true);
    expect(adapterAlerts.closed.some((a) => a.message.includes('above'))).toBe(true);
    expect(adapterAlerts.closed.some((a) => a.message.includes('below'))).toBe(true);

    // Check markers and alert conditions on PineTS.
    const pineTs = await runOnPineTs(demo.source, bars);
    const ptBullSeries = pineTs.plots.get('Bullish cross');
    const ptBearSeries = pineTs.plots.get('Bearish cross');
    const actualPtBull: number[] = [];
    const actualPtBear: number[] = [];
    for (let i = 0; i < bars.length; i += 1) {
      if (ptBullSeries?.[i] === 1) actualPtBull.push(i);
      if (ptBearSeries?.[i] === 1) actualPtBear.push(i);
    }
    expect(actualPtBull).toEqual(expectedBull);
    expect(actualPtBear).toEqual(expectedBear);

    const ptAlertCtx = await runOnPineTsAllAlerts(demo.source, bars);
    const ptAlertConds = (ptAlertCtx.alerts ?? []) as readonly {
      type?: string;
      title?: string;
      bar_index?: number;
    }[];
    const ptBullAlertBars = ptAlertConds
      .filter((a) => a.type === 'alertcondition' && a.title === 'Bullish cross')
      .map((a) => a.bar_index);
    const ptBearAlertBars = ptAlertConds
      .filter((a) => a.type === 'alertcondition' && a.title === 'Bearish cross')
      .map((a) => a.bar_index);
    expect(ptBullAlertBars).toEqual(expectedBull);
    expect(ptBearAlertBars).toEqual(expectedBear);
  }, 60_000);

  it('Higher Timeframe Trend requests timeframe D and holds constant within each day on both engines', async () => {
    const demo = demoByName('Higher Timeframe Trend');
    const dailyBars = buildDailyBarsFor(bars);

    // The adapter with a fake SecurityDataSource recording the request.
    const adapterRequests: SecurityRequest[] = [];
    const fakeSecurity: SecurityDataSource = {
      async candles(req) {
        adapterRequests.push(req);
        return toBarBlock(dailyBars);
      },
    };
    const adapter = await runOnEngine(demo.source, bars, { security: fakeSecurity });
    expect(adapter.error).toBeNull();
    expect(adapterRequests.length).toBeGreaterThan(0);
    expect(
      adapterRequests.some((r) => r.timeframe === '1D' && r.intervalSeconds === 86_400),
      `adapter security requests: ${JSON.stringify(adapterRequests)}`,
    ).toBe(true);

    const adapterPlot = adapter.output.plots.find((p) => p.title === 'Higher-timeframe EMA');
    expect(adapterPlot).toBeDefined();
    const adapterVals = plotValues(adapterPlot?.values ?? new Float64Array());
    const adapterFinite = adapterVals.filter((v): v is number => v !== null);
    expect(adapterFinite.length).toBeGreaterThan(300);

    // Every hourly bar in the same day bucket gets the exact same higher-timeframe EMA value.
    // On syntheticBars, bar `i` has `closeTime = openTime + HOUR_MS`, so the 24th bar of a day
    // closes at the exact instant that daily bar closes (`lookahead_off` sees the newly closed
    // daily bar at `closeTime`, or at the next bar's `openTime`). Check by `closeTime - 1` vs
    // `openTime`: each run of equal values spans a full 24-hour day (24 bars, except edge days).
    const assertDailyConstant = (vals: readonly (number | null)[], label: string) => {
      const runs: { value: number; length: number }[] = [];
      for (const v of vals) {
        if (v === null) continue;
        const prev = runs.at(-1);
        if (prev !== undefined && prev.value === v) {
          prev.length += 1;
        } else {
          runs.push({ value: v, length: 1 });
        }
      }
      // Interior days (excluding the first and last partial days) must each be 24 hourly bars.
      expect(runs.length, `${label} day count`).toBeGreaterThan(10);
      const interior = runs.slice(1, -1);
      expect(interior.length, `${label} interior days`).toBeGreaterThan(10);
      for (const [idx, run] of interior.entries()) {
        expect(run.length, `${label} interior day ${idx} run length`).toBe(24);
      }
    };

    const assertTrendBackground = (
      vals: readonly (number | null)[],
      colors: readonly (number | string | null)[],
      label: string,
    ) => {
      const aboveColors = new Set<number | string>();
      const belowColors = new Set<number | string>();
      for (let i = 0; i < bars.length; i += 1) {
        const v = vals[i];
        const bar = bars[i];
        const c = colors[i];
        if (v === null || v === undefined || bar === undefined) {
          expect(c, `${label} bg[${i}] when na`).toBeNull();
          continue;
        }
        expect(c, `${label} bg[${i}] when finite`).not.toBeNull();
        if (c === null || c === undefined) continue;
        if (bar.close >= v) aboveColors.add(c);
        else belowColors.add(c);
      }
      expect(aboveColors.size, `${label} above colour count`).toBe(1);
      expect(belowColors.size, `${label} below colour count`).toBe(1);
      expect([...aboveColors][0]).not.toBe([...belowColors][0]);
    };

    assertDailyConstant(adapterVals, 'adapter');
    assertTrendBackground(
      adapterVals,
      Array.from(adapter.output.backgrounds[0]?.colors ?? [], (c) =>
        Number.isFinite(c) ? c : null,
      ),
      'adapter',
    );

    // PineTS with a custom provider serving the same hourly + daily bars and recording requests.
    const ptTimeframes: string[] = [];
    const provider = createTestProvider(bars, {
      dailyCandles: dailyBars,
      onRequest: (tf) => ptTimeframes.push(tf),
    });
    const pine = new PineTS(provider, 'BINANCE:BTCUSDT', '60');
    pine.setMaxLoops(100_000);
    const ptCtx = await pine.run(new Indicator(demo.source));
    expect(ptTimeframes.some((tf) => tf === 'D' || tf === '1D')).toBe(true);

    const ptPlots = ptCtx.plots as Record<string, PineTsPlotLike>;
    const ptPlot = Object.values(ptPlots).find((p) => p.title === 'Higher-timeframe EMA');
    expect(ptPlot).toBeDefined();
    const ptVals = (ptPlot?.data ?? []).map((d) =>
      typeof d.value === 'number' && Number.isFinite(d.value) ? d.value : null,
    );
    const ptFinite = ptVals.filter((v): v is number => v !== null);
    expect(ptFinite.length).toBeGreaterThan(300);

    assertDailyConstant(ptVals, 'PineTS');
    const ptBgPlot = Object.values(ptPlots).find((p) =>
      (p._callsiteId ?? '').startsWith('bgcolor#'),
    );
    assertTrendBackground(
      ptVals,
      (ptBgPlot?.data ?? []).map((d) => {
        const c = d.options?.color;
        return typeof c === 'string' && c.length > 0 && c !== 'na' ? c : null;
      }),
      'PineTS',
    );
    expect(new Set(ptFinite).size).toBeGreaterThan(5);
  });

  it('MACD Histogram matches TypeScript reference values and colours all four momentum regimes', async () => {
    const demo = demoByName('MACD Histogram');
    const closes = bars.map((b) => b.close);
    const fast = refEma(closes, 12);
    const slow = refEma(closes, 26);
    const expectedMacd = closes.map((_, i) => {
      const f = fast[i];
      const s = slow[i];
      return f != null && s != null ? f - s : null;
    });
    const expectedSignal = refEma(expectedMacd, 9);
    const expectedHist = expectedMacd.map((m, i) => {
      const s = expectedSignal[i];
      return m != null && s != null ? m - s : null;
    });

    const adapter = await runOnEngine(demo.source, bars);
    expect(adapter.error).toBeNull();
    const pineTs = await runOnPineTs(demo.source, bars);

    const checkSeries = (title: string, expected: readonly (number | null)[]) => {
      const adapterPlot = adapter.output.plots.find((p) => p.title === title);
      expect(adapterPlot, `adapter ${title}`).toBeDefined();
      const adapterVals = plotValues(adapterPlot?.values ?? new Float64Array());
      const ptVals = pineTs.plots.get(title);
      expect(ptVals, `PineTS ${title}`).toBeDefined();
      for (let i = 0; i < bars.length; i += 1) {
        const exp = expected[i] ?? null;
        expectNear(adapterVals[i] ?? null, exp, `adapter ${title}[${i}]`);
        expectNear(ptVals?.[i] ?? null, exp, `PineTS ${title}[${i}]`);
      }
    };

    checkSeries('MACD', expectedMacd);
    checkSeries('Signal', expectedSignal);
    checkSeries('Histogram', expectedHist);

    // Zero hline present.
    expect(adapter.output.hlines.some((h) => h.title === 'Zero' && h.value === 0)).toBe(true);
    expect(pineTs.interface.outputs).toContain('hline:Zero');

    // Histogram uses all 4 colour inputs across the 400 oscillating bars on both engines.
    const histPlot = adapter.output.plots.find((p) => p.title === 'Histogram');
    const adapterDistinctColors = new Set(
      Array.from(histPlot?.colors ?? []).filter((c) => Number.isFinite(c)),
    );
    expect(adapterDistinctColors.size).toBe(4);
    // Each bar takes the colour input of its regime (the inputs' defaults), not just any of four.
    for (let i = 1; i < bars.length; i += 1) {
      const hist = expectedHist[i] ?? null;
      const prev = expectedHist[i - 1] ?? null;
      if (
        hist === null ||
        Math.abs(hist) < 1e-9 ||
        (prev !== null && Math.abs(hist - prev) < 1e-9)
      ) {
        continue;
      }
      const expectedColor =
        hist >= 0
          ? prev === null || hist >= prev
            ? 0x089981ff
            : 0x08998166
          : prev === null || hist <= prev
            ? 0xf23645ff
            : 0xf2364566;
      expect(histPlot?.colors[i], `adapter Histogram colour[${i}]`).toBe(expectedColor);
    }

    const ptHistPlot = Object.values(pineTs.context.plots as Record<string, PineTsPlotLike>).find(
      (p) => p.title === 'Histogram',
    );
    const ptDistinctColors = new Set(
      (ptHistPlot?.data ?? [])
        .map((d) => d.options?.color)
        .filter((c): c is string => typeof c === 'string' && c.length > 0 && c !== 'na'),
    );
    expect(ptDistinctColors.size).toBe(4);
  });

  it('Pivot Levels never holds more than `keep` lines or labels per side on both engines', async () => {
    const demo = demoByName('Pivot Levels');
    const keep = 5;

    for (const barCount of [150, 400]) {
      const slice = bars.slice(0, barCount);
      const adapter = await runOnEngine(demo.source, slice);
      expect(adapter.error).toBeNull();

      // Count lines and labels per side by colour.
      const linesByColor = new Map<number, number>();
      for (const line of adapter.output.lines) {
        expect(line.y1).toBe(line.y2);
        expect(line.x2).toBe(barCount - 1);
        linesByColor.set(line.color, (linesByColor.get(line.color) ?? 0) + 1);
      }
      const labelsByColor = new Map<number, number>();
      for (const label of adapter.output.labels) {
        expect(label.x).toBe(barCount - 1);
        if (label.color !== null) {
          labelsByColor.set(label.color, (labelsByColor.get(label.color) ?? 0) + 1);
        }
      }
      expect(adapter.output.lines.length).toBeGreaterThan(0);
      expect(adapter.output.lines.length).toBeLessThanOrEqual(keep * 2);
      expect(adapter.output.labels.length).toBe(adapter.output.lines.length);
      for (const count of linesByColor.values()) {
        expect(count).toBeLessThanOrEqual(keep);
      }
      for (const count of labelsByColor.values()) {
        expect(count).toBeLessThanOrEqual(keep);
      }

      // Same invariant on PineTS.
      const pineTs = await runOnPineTs(demo.source, slice);
      const plots = pineTs.context.plots as Record<
        string,
        { data?: readonly { value?: unknown }[] }
      >;
      const ptLines = (plots.__lines__?.data?.at(-1)?.value ?? []) as readonly {
        color?: string;
        y1?: number;
        y2?: number;
        x2?: number;
      }[];
      const ptLabels = (plots.__labels__?.data?.at(-1)?.value ?? []) as readonly {
        color?: string;
        x?: number;
      }[];
      expect(ptLines.length).toBeGreaterThan(0);
      expect(ptLines.length).toBeLessThanOrEqual(keep * 2);
      expect(ptLabels.length).toBe(ptLines.length);

      const ptLinesByColor = new Map<string, number>();
      for (const line of ptLines) {
        expect(line.y1).toBe(line.y2);
        expect(line.x2).toBe(barCount - 1);
        const c = String(line.color ?? '');
        ptLinesByColor.set(c, (ptLinesByColor.get(c) ?? 0) + 1);
      }
      for (const count of ptLinesByColor.values()) {
        expect(count).toBeLessThanOrEqual(keep);
      }
    }

    // Also confirm `keep = 2` caps each side at 2 (so 4 total on 400 bars, where >2 pivots exist).
    const adapterCapped = await runOnEngine(demo.source, bars, {
      inputs: { keep: { kind: 'int', value: 2 } },
    });
    expect(adapterCapped.error).toBeNull();
    expect(adapterCapped.output.lines.length).toBeLessThanOrEqual(4);
    expect(adapterCapped.output.labels.length).toBeLessThanOrEqual(4);
    expect(adapterCapped.output.lines.length).toBeGreaterThan(0);

    const ptCapped = await runOnPineTs(demo.source, bars, { keep: 2 });
    const ptCappedPlots = ptCapped.context.plots as Record<
      string,
      { data?: readonly { value?: unknown }[] }
    >;
    const ptCappedLines = (ptCappedPlots.__lines__?.data?.at(-1)?.value ??
      []) as readonly unknown[];
    const ptCappedLabels = (ptCappedPlots.__labels__?.data?.at(-1)?.value ??
      []) as readonly unknown[];
    expect(ptCappedLines.length).toBeLessThanOrEqual(4);
    expect(ptCappedLabels.length).toBeLessThanOrEqual(4);
    expect(ptCappedLines.length).toBeGreaterThan(0);
  });

  it('RSI Zones background matches RSI being outside the overbought/oversold zone on both engines', async () => {
    const demo = demoByName('RSI Zones');

    // Run both on `bars` and on a swing series that visits both overbought (> 70) and oversold (< 30).
    const swingBars: Candle[] = Array.from({ length: 80 }, (_, i) => {
      const close =
        i < 25 ? 100 - i * 1.5 : i < 55 ? 62.5 + (i - 25) * 2.0 : 122.5 - (i - 55) * 2.0;
      return {
        openTime: 1_700_000_000_000 + i * HOUR_MS,
        closeTime: 1_700_000_000_000 + (i + 1) * HOUR_MS,
        open: close,
        high: close + 0.5,
        low: close - 0.5,
        close,
        volume: 500,
      };
    });

    const checkSeries = async (
      candles: readonly Candle[],
      label: string,
      requireBothSides: boolean,
    ) => {
      const closes = candles.map((b) => b.close);
      const expectedRsi = refRsi(closes, 14);
      const expectedOverbought = expectedRsi.map((v) => v !== null && v > 70);
      const expectedOversold = expectedRsi.map((v) => v !== null && v < 30);
      const expectedOutside = expectedRsi.map((v) => v !== null && (v > 70 || v < 30));
      expect(expectedOutside.some(Boolean), `${label}: must enter outer zone`).toBe(true);
      expect(
        expectedOutside.some((v) => !v),
        `${label}: must spend bars inside zone`,
      ).toBe(true);
      if (requireBothSides) {
        expect(expectedOverbought.some(Boolean), `${label}: must reach overbought`).toBe(true);
        expect(expectedOversold.some(Boolean), `${label}: must reach oversold`).toBe(true);
      }

      const adapter = await runOnEngine(demo.source, candles);
      expect(adapter.error).toBeNull();
      const adapterRsi = plotValues(
        adapter.output.plots.find((p) => p.title === 'RSI')?.values ?? new Float64Array(),
      );
      const adapterBg = adapter.output.backgrounds[0]?.colors;
      expect(adapterBg).toBeDefined();
      expect(adapter.output.hlines.map((h) => h.value).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(
        [30, 50, 70],
      );

      const pineTs = await runOnPineTs(demo.source, candles);
      const ptRsi = pineTs.plots.get('RSI');
      expect(ptRsi).toBeDefined();
      const ptBg = pineTsBackgroundFlags(pineTs.context.plots as Record<string, PineTsPlotLike>);

      for (let i = 0; i < candles.length; i += 1) {
        expectNear(adapterRsi[i] ?? null, expectedRsi[i] ?? null, `${label} adapter RSI[${i}]`);
        expectNear(ptRsi?.[i] ?? null, expectedRsi[i] ?? null, `${label} PineTS RSI[${i}]`);
        expect(Number.isFinite(adapterBg?.[i] ?? Number.NaN), `${label} adapter bg[${i}]`).toBe(
          expectedOutside[i],
        );
        expect(ptBg[i], `${label} PineTS bg[${i}]`).toBe(expectedOutside[i]);
      }
    };

    await checkSeries(bars, 'synthetic', false);
    await checkSeries(swingBars, 'swing', true);
  });

  it('Stats Table creates a top-right table with 4 filled rows on both engines', async () => {
    const demo = demoByName('Stats Table');

    const adapter = await runOnEngine(demo.source, bars);
    expect(adapter.error).toBeNull();
    expect(adapter.output.tables).toHaveLength(1);
    const adapterTable = adapter.output.tables[0];
    expect(adapterTable?.position).toBe('top_right');
    expect(adapterTable?.rows).toBe(4);
    expect(adapterTable?.columns).toBe(2);
    const adapterFilledRows = new Set(
      (adapterTable?.cells ?? [])
        .filter((cell) => cell.text.trim().length > 0 && cell.text !== 'n/a')
        .map((cell) => cell.row),
    );
    expect(adapterFilledRows.size).toBe(4);
    for (let row = 0; row < 4; row += 1) {
      const rowCells = (adapterTable?.cells ?? []).filter((c) => c.row === row);
      expect(rowCells.length, `adapter row ${row} cells`).toBe(2);
      for (const cell of rowCells) {
        expect(cell.text.trim().length, `adapter cell (${cell.column},${row})`).toBeGreaterThan(0);
        expect(cell.text, `adapter cell (${cell.column},${row})`).not.toBe('n/a');
      }
    }

    const pineTs = await runOnPineTs(demo.source, bars);
    const plots = pineTs.context.plots as Record<string, { data?: readonly { value?: unknown }[] }>;
    const ptTables = (plots.__tables__?.data?.at(-1)?.value ?? []) as readonly {
      position?: string;
      rows?: number;
      columns?: number;
      cells?: readonly (readonly ({ text?: string } | null)[])[];
    }[];
    expect(ptTables).toHaveLength(1);
    const ptTable = ptTables[0];
    expect(ptTable?.position).toBe('top_right');
    expect(ptTable?.rows).toBe(4);
    expect(ptTable?.columns).toBe(2);
    const ptRows = ptTable?.cells ?? [];
    expect(ptRows).toHaveLength(4);
    for (let row = 0; row < 4; row += 1) {
      const rowCells = ptRows[row] ?? [];
      expect(rowCells.length, `PineTS row ${row} cells`).toBe(2);
      for (let col = 0; col < 2; col += 1) {
        const text = rowCells[col]?.text ?? '';
        expect(text.trim().length, `PineTS cell (${col},${row})`).toBeGreaterThan(0);
        expect(text, `PineTS cell (${col},${row})`).not.toBe('n/a');
      }
    }
  });

  it('Volume Spike Alert fires on known spike bars and only there, on both engines', async () => {
    const demo = demoByName('Volume Spike Alert');
    const spikeBars = new Set([30, 48]);
    // Bar 40's 410 sits just under its threshold (3 × 140.5 = 421.5): it must not count.
    const volumeAt = (i: number): number => {
      if (i === 30) return 600;
      if (i === 48) return 700;
      return i === 40 ? 410 : 100;
    };
    const series: Candle[] = Array.from({ length: 60 }, (_, i) => ({
      openTime: 1_700_000_000_000 + i * HOUR_MS,
      closeTime: 1_700_000_000_000 + (i + 1) * HOUR_MS,
      open: 100,
      high: 101,
      low: 99,
      close: 100.5,
      volume: volumeAt(i),
    }));

    const expectedAvg = refSma(
      series.map((b) => b.volume),
      20,
    );
    const expectedThreshold = expectedAvg.map((v) => (v !== null ? v * 3 : null));

    // Check plots and colours through the adapter.
    const adapter = await runOnEngine(demo.source, series);
    expect(adapter.error).toBeNull();
    const adapterThreshold = plotValues(
      adapter.output.plots.find((p) => p.title === 'Threshold')?.values ?? new Float64Array(),
    );
    const adapterVolPlot = adapter.output.plots.find((p) => p.title === 'Volume');
    expect(adapterVolPlot).toBeDefined();
    for (let i = 0; i < series.length; i += 1) {
      expectNear(
        adapterThreshold[i] ?? null,
        expectedThreshold[i] ?? null,
        `adapter Threshold[${i}]`,
      );
    }
    const normalColor = adapterVolPlot?.colors[25];
    const spikeColor = adapterVolPlot?.colors[30];
    expect(normalColor).not.toBe(spikeColor);
    for (let i = 20; i < series.length; i += 1) {
      expect(adapterVolPlot?.colors[i], `adapter volume colour[${i}]`).toBe(
        spikeBars.has(i) ? spikeColor : normalColor,
      );
    }

    // Stream realtime bars through the adapter: fires ONLY on closing ticks of bars 30 and 48.
    const adapterAlerts = await streamAlertsOnEngine(demo.source, series, 22);
    expect(adapterAlerts.forming).toEqual([]);
    expect(adapterAlerts.closed.map((a) => a.bar)).toEqual([30, 48]);
    for (const alert of adapterAlerts.closed) {
      expect(alert.frequency).toBe('once_per_bar_close');
      expect(alert.message).toContain('BTCUSDT');
      expect(alert.message).toMatch(/\d+\.\d+x/);
    }

    // Check plots and alerts on PineTS.
    const ptAlertCtx = await runOnPineTsAllAlerts(demo.source, series);
    const ptAlerts = (ptAlertCtx.alerts ?? []) as readonly {
      type?: string;
      bar_index?: number;
      message?: string;
      freq?: string;
    }[];
    expect(ptAlerts.map((a) => a.bar_index)).toEqual([30, 48]);
    for (const alert of ptAlerts) {
      expect(alert.message).toContain('BTCUSDT');
      expect(alert.message).toMatch(/\d+\.\d+x/);
    }
  }, 60_000);
});
