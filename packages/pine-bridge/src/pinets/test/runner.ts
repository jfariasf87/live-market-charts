// Test helpers for PT-07: a real PineTS bar hook calling `beginBar`/`endBar`, fixture step runner
// matching `packages/pine-bridge/test/fixtures/pinets/dump.ts`, and snapshot comparator with
// `docs/pine-ts.md` §5's named-colour equivalence table.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Candle } from '@md/protocol/base';
import type { PineOutputSnapshot } from '@md/protocol/pine';
import { CORPUS_START_MS, SyntheticSecurityData, syntheticBars } from '@md/testkit/candles';
import { Context, Indicator, type IProvider, type ISymbolInfo, type Kline, PineTS } from 'pinets';
import type { BarHook } from '../hook.ts';
import { beginBar, createDrawingIds, type DrawingIdState, endBar } from '../ids.ts';

/** The 13 scripts written for the protocol fixtures (`packages/protocol/test/fixtures/pine/scripts`). */
export const FIXTURE_SCRIPT_NAMES = [
  'boxes',
  'breakouts',
  'heatmap',
  'labels',
  'levels',
  'linefills',
  'lines',
  'logs-and-alerts',
  'polylines',
  'series-kinds',
  'strategy',
  'table',
  'timed',
] as const;

export type FixtureScriptName = (typeof FIXTURE_SCRIPT_NAMES)[number];

export const FIXTURE_BAR_MS = 3_600_000;
const FIXTURE_HISTORY = 150;
const FIXTURE_TICKS = 3;
const MINUTE_MS = 60_000;
const TEST_TICKER = 'BTCUSDT';
const TEST_PREFIX = 'BINANCE';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const SCRIPTS_DIR = join(REPO_ROOT, 'packages', 'protocol', 'test', 'fixtures', 'pine', 'scripts');
const RUNS_DIR = join(REPO_ROOT, 'packages', 'protocol', 'test', 'fixtures', 'pine', 'runs');

/**
 * Named-colour RGB differences listed in `docs/pine-ts.md` §5 lines 1230–1231
 * (DegenView RGB → PineTS / TradingView RGB). Alpha bytes must still match identically.
 * Also covers the default plot colour (`#2196F3` → `#2962FF`, line 1231), which shares `blue`.
 */
export const SECTION_5_COLOR_EQUIVALENTS: ReadonlyMap<number, number> = new Map([
  [0x000000, 0x363a45], // black: docs/pine-ts.md:1230
  [0x2196f3, 0x2962ff], // blue & default plot colour: docs/pine-ts.md:1230-1231
  [0x0d47a1, 0x311b92], // navy: docs/pine-ts.md:1230
  [0x827717, 0x808000], // olive: docs/pine-ts.md:1230
  [0x00897b, 0x089981], // teal: docs/pine-ts.md:1230
  [0xffeb3b, 0xfdd835], // yellow: docs/pine-ts.md:1230
]);

/** Returns true when two packed `0xRRGGBBAA` colours are identical or differ only by §5's table. */
export function colorsEquivalent(actual: number | null, expected: number | null): boolean {
  if (actual === expected) return true;
  if (actual === null || expected === null) return false;
  const actualAlpha = actual & 0xff;
  const expectedAlpha = expected & 0xff;
  if (actualAlpha !== expectedAlpha) return false;
  const actualRgb = actual >>> 8;
  const expectedRgb = expected >>> 8;
  return SECTION_5_COLOR_EQUIVALENTS.get(expectedRgb) === actualRgb;
}

/** Numeric comparison tolerance from PT-07 / `docs/pine-ts.md` §5 line 1232. */
export function numbersNear(actual: number | null, expected: number | null): boolean {
  if (actual === expected) return true;
  if (actual === null || expected === null) return false;
  const tolerance = Math.max(1e-9 * Math.abs(expected), 1e-8);
  return Math.abs(actual - expected) <= tolerance;
}

/** Reads one fixture script's Pine source. */
export function readFixtureScript(name: FixtureScriptName): string {
  return readFileSync(join(SCRIPTS_DIR, `${name}.pine`), 'utf8');
}

/** Reads the DegenView reference snapshot from `packages/protocol/test/fixtures/pine/runs/<name>.json`. */
export function readReferenceSnapshot(name: FixtureScriptName): PineOutputSnapshot {
  const raw = JSON.parse(readFileSync(join(RUNS_DIR, `${name}.json`), 'utf8')) as {
    readonly snapshot: PineOutputSnapshot;
  };
  return raw.snapshot;
}

function toKline(candle: Candle): Kline {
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

function testSymbolInfo(ticker: string): ISymbolInfo {
  return {
    current_contract: '',
    description: ticker,
    isin: '',
    main_tickerid: `${TEST_PREFIX}:${ticker}`,
    prefix: TEST_PREFIX,
    root: ticker,
    ticker,
    tickerid: `${TEST_PREFIX}:${ticker}`,
    type: 'crypto',
    basecurrency: '',
    country: '',
    currency: 'USD',
    timezone: 'Etc/UTC',
    employees: Number.NaN,
    industry: '',
    sector: '',
    shareholders: Number.NaN,
    shares_outstanding_float: Number.NaN,
    shares_outstanding_total: Number.NaN,
    expiration_date: Number.NaN,
    session: '24x7',
    volumetype: 'base',
    mincontract: 0,
    minmove: 1,
    mintick: 0.01,
    pointvalue: 1,
    pricescale: 100,
    recommendations_buy: Number.NaN,
    recommendations_buy_strong: Number.NaN,
    recommendations_date: Number.NaN,
    recommendations_hold: Number.NaN,
    recommendations_sell: Number.NaN,
    recommendations_sell_strong: Number.NaN,
    recommendations_total: Number.NaN,
    target_price_average: Number.NaN,
    target_price_date: Number.NaN,
    target_price_estimates: Number.NaN,
    target_price_high: Number.NaN,
    target_price_low: Number.NaN,
    target_price_median: Number.NaN,
  };
}

function intervalSeconds(timeframe: string): number {
  const match = /^(\d*)([a-zA-Z]?)$/.exec(timeframe.trim());
  if (match === null) return Number.NaN;
  const count = match[1] === '' ? 1 : Number(match[1]);
  switch (match[2]) {
    case '':
      return count * 60;
    case 'S':
    case 's':
      return count;
    case 'h':
    case 'H':
      return count * 3600;
    case 'D':
    case 'd':
      return count * 86_400;
    case 'W':
    case 'w':
      return count * 604_800;
    case 'M':
      return count * 30 * 86_400;
    case 'm':
      return match[1] === '' ? 30 * 86_400 : count * 60;
    default:
      return Number.NaN;
  }
}

/** Minimal `IProvider` over `Candle[]` for tests, mirroring `dump.ts`'s `SpikeProvider`. */
export class TestCandleProvider implements IProvider {
  readonly bars: Candle[];
  readonly timeframe: string;
  readonly #security: SyntheticSecurityData;

  constructor(bars: Candle[], timeframe = '60') {
    this.bars = bars;
    this.timeframe = timeframe;
    const first = bars[0]?.openTime ?? CORPUS_START_MS;
    this.#security = new SyntheticSecurityData(first, bars.at(-1)?.openTime ?? first);
  }

  async getMarketData(
    tickerId: string,
    timeframe: string,
    limit?: number,
    sDate?: number,
    eDate?: number,
  ): Promise<Kline[]> {
    const own = tickerId === TEST_TICKER && timeframe === this.timeframe;
    const series = own
      ? this.bars
      : (this.#security.klines({ symbol: tickerId, interval: intervalSeconds(timeframe) }) ?? []);
    let picked = series.filter(
      (bar) =>
        (sDate === undefined || bar.openTime >= sDate) &&
        (eDate === undefined || bar.openTime <= eDate),
    );
    if (limit !== undefined && limit > 0 && picked.length > limit) {
      picked = picked.slice(picked.length - limit);
    }
    return picked.map(toKline);
  }

  async getSymbolInfo(tickerId: string): Promise<ISymbolInfo> {
    return testSymbolInfo(tickerId.includes(':') ? (tickerId.split(':')[1] ?? tickerId) : tickerId);
  }

  configure(): void {}
}

let logsSilenced = false;

/** Turns off PineTS's `log.*` console output once per process so fixture tests stay quiet. */
function silencePineTsLogs(): void {
  if (logsSilenced) return;
  logsSilenced = true;
  const probe = new Context({ marketData: [], source: [] });
  const log = Object.getPrototypeOf(probe.pine.log) as Record<string, unknown>;
  for (const level of ['info', 'warning', 'error']) {
    log[level] = () => undefined;
  }
}

/**
 * The bar hook (`PineTS.setBarHook`) that runs `beginBar` and `endBar` around every main-context
 * bar, throwing if `endBar` reports a fault.
 */
export function drawingIdHook(ids: DrawingIdState): BarHook {
  return {
    beforeBar: (ctx) => beginBar(ids, ctx.idx),
    afterBar: (ctx) => {
      const end = endBar(ids, ctx);
      if (!end.ok) throw new Error(`${end.fault.code}: ${end.fault.message}`);
    },
  };
}

/** One step of `dump.ts`'s fixture run. */
export interface FixtureStep {
  readonly label: string;
  readonly bars: readonly Candle[];
  readonly nowMs: number;
}

function forming(bar: Candle, tick: number): Candle {
  const close = bar.open + ((bar.close - bar.open) * tick) / FIXTURE_TICKS;
  return {
    ...bar,
    closeTime: Number.MAX_SAFE_INTEGER,
    high: Math.max(bar.open, close),
    low: Math.min(bar.open, close),
    close,
    volume: (bar.volume * tick) / FIXTURE_TICKS,
  };
}

/** Builds `dump.ts`'s exact 7 steps over 152 hourly `syntheticBars`. */
export function fixtureSteps(): {
  readonly bars: readonly Candle[];
  readonly steps: readonly FixtureStep[];
} {
  const bars = syntheticBars(FIXTURE_HISTORY + 2, { spacingMs: FIXTURE_BAR_MS });
  const history = bars.slice(0, FIXTURE_HISTORY);
  const next = bars[FIXTURE_HISTORY];
  const after = bars[FIXTURE_HISTORY + 1];
  if (next === undefined || after === undefined) {
    throw new Error('fixtureSteps requires HISTORY + 2 bars');
  }
  const steps: FixtureStep[] = [{ label: 'history', bars: history, nowMs: next.openTime }];
  for (let tick = 1; tick <= FIXTURE_TICKS; tick += 1) {
    const chart = [...history, forming(next, tick)];
    const nowMs = next.openTime + tick * MINUTE_MS;
    steps.push({ label: `tick ${tick}`, bars: chart, nowMs });
    if (tick === 2) steps.push({ label: 'tick 2 again', bars: chart, nowMs: nowMs + 1 });
  }
  steps.push({ label: 'close', bars: bars.slice(0, FIXTURE_HISTORY + 1), nowMs: next.closeTime });
  steps.push({
    label: 'next bar',
    bars: bars.slice(0, FIXTURE_HISTORY + 2),
    nowMs: after.closeTime,
  });
  return { bars, steps };
}

/** Runs `source` on real PineTS over `bars` with `Date.now` pinned to `nowMs` and the id hook attached. */
export async function runWithHook(
  source: string,
  bars: readonly Candle[],
  nowMs: number,
  timeframe = '60',
): Promise<{
  readonly ctx: Context;
  readonly ids: DrawingIdState;
  readonly pine: PineTS;
  readonly provider: TestCandleProvider;
}> {
  silencePineTsLogs();
  const ids = createDrawingIds();
  const indicator = new Indicator(source);
  await indicator.resolveImports(null);
  const script = indicator.prepare().fn;
  const provider = new TestCandleProvider([...bars], timeframe);
  const realNow = Date.now;
  Date.now = () => nowMs;
  try {
    const pine = new PineTS(provider, TEST_TICKER, timeframe);
    pine.setAlertMode('all');
    pine.setMaxLoops(100_000);
    pine.setFillsOnTickGrid(false);
    pine.setBarHook(drawingIdHook(ids));
    const ctx = await pine.runPretranspiled(script);
    return { ctx, ids, pine, provider };
  } finally {
    Date.now = realNow;
  }
}

/**
 * Runs every step of `dump.ts` for `source` with `Date.now` pinned to each step's clock, returning
 * the last step's `Context`, `DrawingIdState` and bar open times.
 */
export async function runFixtureSteps(source: string): Promise<{
  readonly ctx: Context;
  readonly ids: DrawingIdState;
  readonly barOpenTimes: readonly number[];
  readonly barMs: number;
}> {
  const { bars, steps } = fixtureSteps();
  let lastCtx: Context | null = null;
  let lastIds: DrawingIdState | null = null;
  for (const step of steps) {
    const result = await runWithHook(source, step.bars, step.nowMs);
    lastCtx = result.ctx;
    lastIds = result.ids;
  }
  if (lastCtx === null || lastIds === null) {
    throw new Error('no fixture steps ran');
  }
  return {
    ctx: lastCtx,
    ids: lastIds,
    barOpenTimes: bars.map((bar) => bar.openTime),
    barMs: FIXTURE_BAR_MS,
  };
}
