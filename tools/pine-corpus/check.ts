// Pine corpus verification engine (P-08, Q-04).
// For every script, runs it through `@md/pine-bridge/pinets` and checks four invariants:
//   1. It compiles with zero error diagnostics.
//   2. It runs on synthetic historical bars + live ticks without runtime errors or out-of-sync deltas.
//   3. Live ticks end with the exact same decoded output snapshot as one fresh run on the final bars.
//   4. Two independent runs agree identically (determinism).
import { createLibrarySource, titleOf } from '@md/pine-bridge/data';
import { PineOutputStore } from '@md/pine-bridge/output-store';
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import {
  CHART_THEME_DARK,
  type InstanceSpec,
  type LibrarySource,
  type SecurityDataSource,
  type SymbolInfo,
} from '@md/protocol/pine';
import { Lcg, SyntheticSecurityData, syntheticBars, toBarBlock } from '@md/testkit/candles';
import type { CorpusScript } from './load.ts';

export const DEFAULT_CORPUS_BARS = 300;
export const DEFAULT_CORPUS_TICKS = 5;

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const FEED_ID = 'chart';

const CORPUS_SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};

export interface CorpusCheckOptions {
  readonly scripts: readonly CorpusScript[];
  readonly bars?: number;
  readonly ticks?: number;
}

export interface CorpusScriptResult {
  readonly name: string;
  readonly group: string;
  readonly kind: 'indicator' | 'strategy' | 'library';
  readonly compileOk: boolean;
  readonly compileCodes: readonly string[];
  readonly compileMs: number;
  readonly runOk: boolean;
  readonly runMs: number;
  readonly liveMatchesFresh: boolean;
  readonly deterministic: boolean;
  readonly plots: number;
  readonly drawings: number;
  readonly alerts: number;
  readonly trades: number | null;
  readonly issues: readonly string[];
}

export interface CorpusReport {
  readonly bars: number;
  readonly ticks: number;
  readonly totals: {
    readonly scripts: number;
    readonly passed: number;
    readonly failed: number;
    readonly libraries: number;
  };
  readonly scripts: readonly CorpusScriptResult[];
}

function specFor(source: string): InstanceSpec {
  return {
    feed: FEED_ID,
    source,
    inputs: {},
    theme: CHART_THEME_DARK,
    alertMode: true,
    logs: false,
    styleOverrides: {},
    visibleRange: null,
  };
}

function forming(bar: Candle, random: Lcg, part: number): Candle {
  const close = bar.low + (bar.high - bar.low) * random.next();
  return {
    openTime: bar.openTime,
    closeTime: UNCONFIRMED_CLOSE_TIME,
    open: bar.open,
    high: Math.max(bar.open, close),
    low: Math.min(bar.open, close),
    close,
    volume: bar.volume * part,
  };
}

function buildLibrarySource(scripts: readonly CorpusScript[]): LibrarySource {
  const entries = scripts.map((script) => ({
    name: script.name,
    kind: titleOf(script.source) === null ? ('indicator' as const) : ('library' as const),
    source: script.source,
  }));
  return createLibrarySource({ list: () => entries });
}

/** Deep structural comparison handling typed arrays (`Float64Array`, `Uint8Array`) and `NaN`. */
export function sameValue(a: unknown, b: unknown, path = 'root'): string | null {
  if (Object.is(a, b)) return null;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) {
    return null;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return `${path}: ${String(a)} !== ${String(b)}`;
  }

  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
    if (a.constructor !== b.constructor) {
      return `${path}: typed array kinds differ (${a.constructor.name} vs ${b.constructor.name})`;
    }
    const left = a as unknown as ArrayLike<number>;
    const right = b as unknown as ArrayLike<number>;
    if (left.length !== right.length) {
      return `${path}: length ${left.length} !== ${right.length}`;
    }
    for (let i = 0; i < left.length; i += 1) {
      const lv = left[i];
      const rv = right[i];
      if (!Object.is(lv, rv)) {
        return `${path}[${i}]: ${String(lv)} !== ${String(rv)}`;
      }
    }
    return null;
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: length ${a.length} !== ${b.length}`;
    for (let i = 0; i < a.length; i += 1) {
      const diff = sameValue(a[i], b[i], `${path}[${i}]`);
      if (diff !== null) return diff;
    }
    return null;
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    return `${path}: array vs object`;
  }

  const leftObj = a as Record<string, unknown>;
  const rightObj = b as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj).sort();
  const rightKeys = Object.keys(rightObj).sort();
  if (leftKeys.length !== rightKeys.length) {
    return `${path}: key count ${leftKeys.length} !== ${rightKeys.length}`;
  }
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i];
    if (key === undefined || key !== rightKeys[i]) {
      return `${path}: keys differ (${String(key)} vs ${String(rightKeys[i])})`;
    }
    const diff = sameValue(leftObj[key], rightObj[key], `${path}.${key}`);
    if (diff !== null) return diff;
  }
  return null;
}

interface LiveExecution {
  readonly ok: boolean;
  readonly error: string | null;
  readonly output: PineOutputStore['output'];
  readonly finalBars: readonly Candle[];
  readonly finalClock: number;
  readonly alerts: number;
  readonly runMs: number;
}

async function runLiveSequence(
  source: string,
  bars: readonly Candle[],
  historyCount: number,
  ticks: number,
  security: SecurityDataSource,
  libraries: LibrarySource,
): Promise<LiveExecution> {
  const random = new Lcg(0x5eed_0f_71c5n);
  const bar0 = bars[historyCount];
  const bar1 = bars[historyCount + 1];
  if (bar0 === undefined || bar1 === undefined) {
    throw new RangeError('Not enough synthetic bars for live sequence');
  }

  const engine = createPineTsEngine({ security, libraries });
  const store = new PineOutputStore();
  let alerts = 0;
  const started = performance.now();

  await engine.createFeed(
    FEED_ID,
    CORPUS_SYMBOL,
    toBarBlock([...bars.slice(0, historyCount), forming(bar0, random, 0.2)]),
  );
  const created = await engine.createInstance('live', specFor(source));
  if (created.kind !== 'created') {
    return {
      ok: false,
      error: `createInstance invalid: ${created.diagnostic.code} (${created.diagnostic.message})`,
      output: null,
      finalBars: [],
      finalClock: 0,
      alerts: 0,
      runMs: performance.now() - started,
    };
  }

  const step = async (nowMs: number, label: string): Promise<string | null> => {
    const res = await engine.run('live', { nowMs });
    if (res.kind !== 'output') {
      return `${label}: run failed (${res.failure.code}: ${res.failure.message})`;
    }
    if (res.error !== null) {
      return `${label}: script error (${res.error.code}: ${res.error.message})`;
    }
    const applied = store.apply(res.delta);
    if (applied.kind !== 'applied') {
      return `${label}: delta apply failed (${applied.kind})`;
    }
    alerts += res.alerts.length;
    return null;
  };

  let clock = bar0.openTime + MINUTE_MS;
  let err = await step(clock, 'history');
  if (err !== null) {
    return {
      ok: false,
      error: err,
      output: store.output,
      finalBars: [],
      finalClock: clock,
      alerts,
      runMs: performance.now() - started,
    };
  }

  for (let t = 1; t <= ticks; t += 1) {
    const part = 0.2 + (0.7 * t) / ticks;
    await engine.spliceFeed(FEED_ID, historyCount, toBarBlock([forming(bar0, random, part)]));
    clock += MINUTE_MS;
    err = await step(clock, `tick ${t}`);
    if (err !== null) {
      return {
        ok: false,
        error: err,
        output: store.output,
        finalBars: [],
        finalClock: clock,
        alerts,
        runMs: performance.now() - started,
      };
    }
  }

  await engine.spliceFeed(FEED_ID, historyCount, toBarBlock([bar0]));
  clock = bar0.closeTime;
  err = await step(clock, 'close');
  if (err !== null) {
    return {
      ok: false,
      error: err,
      output: store.output,
      finalBars: [],
      finalClock: clock,
      alerts,
      runMs: performance.now() - started,
    };
  }

  let last = forming(bar1, random, 0.3);
  await engine.spliceFeed(FEED_ID, historyCount + 1, toBarBlock([last]));
  clock = bar1.openTime + MINUTE_MS;
  err = await step(clock, 'next bar open');
  if (err !== null) {
    return {
      ok: false,
      error: err,
      output: store.output,
      finalBars: [],
      finalClock: clock,
      alerts,
      runMs: performance.now() - started,
    };
  }

  for (let t = 1; t <= 2; t += 1) {
    last = forming(bar1, random, 0.3 + t * 0.2);
    await engine.spliceFeed(FEED_ID, historyCount + 1, toBarBlock([last]));
    clock += MINUTE_MS;
    err = await step(clock, `next bar tick ${t}`);
    if (err !== null) {
      return {
        ok: false,
        error: err,
        output: store.output,
        finalBars: [],
        finalClock: clock,
        alerts,
        runMs: performance.now() - started,
      };
    }
  }

  return {
    ok: true,
    error: null,
    output: store.output,
    finalBars: [...bars.slice(0, historyCount + 1), last],
    finalClock: clock,
    alerts,
    runMs: performance.now() - started,
  };
}

async function runFresh(
  source: string,
  finalBars: readonly Candle[],
  finalClock: number,
  security: SecurityDataSource,
  libraries: LibrarySource,
): Promise<{ readonly ok: boolean; readonly error: string | null; readonly output: unknown }> {
  const engine = createPineTsEngine({ security, libraries });
  const store = new PineOutputStore();
  await engine.createFeed(FEED_ID, CORPUS_SYMBOL, toBarBlock(finalBars));
  const created = await engine.createInstance('fresh', specFor(source));
  if (created.kind !== 'created') {
    return { ok: false, error: `fresh invalid: ${created.diagnostic.code}`, output: null };
  }
  const res = await engine.run('fresh', { nowMs: finalClock });
  if (res.kind !== 'output') {
    return { ok: false, error: `fresh failed: ${res.failure.code}`, output: null };
  }
  if (res.error !== null) {
    return { ok: false, error: `fresh script error: ${res.error.code}`, output: null };
  }
  const applied = store.apply(res.delta);
  if (applied.kind !== 'applied') {
    return { ok: false, error: `fresh delta apply: ${applied.kind}`, output: null };
  }
  return { ok: true, error: null, output: store.output };
}

/** Runs every script in `options.scripts` through the PineTS corpus checks. */
export async function runCorpusCheck(options: CorpusCheckOptions): Promise<CorpusReport> {
  const historyCount = options.bars ?? DEFAULT_CORPUS_BARS;
  const ticks = options.ticks ?? DEFAULT_CORPUS_TICKS;
  const allBars = syntheticBars(historyCount + 5, { spacingMs: HOUR_MS });
  const security = SyntheticSecurityData.over(allBars);
  const libraries = buildLibrarySource(options.scripts);

  const results: CorpusScriptResult[] = [];
  for (const script of options.scripts) {
    const issues: string[] = [];
    const compiler = createPineTsEngine({ security, libraries });
    const compileStart = performance.now();
    const compiled = await compiler.compile(script.source);
    const compileMs = performance.now() - compileStart;
    const compileCodes = compiled.diagnostics.map((d) => d.code);
    const compileOk = !compiled.diagnostics.some((d) => d.severity === 'error');
    const kind = compiled.declaration.scriptType;

    if (!compileOk) {
      issues.push(
        `compile errors: ${compiled.diagnostics
          .filter((d) => d.severity === 'error')
          .map((d) => `${d.code} (${d.message})`)
          .join('; ')}`,
      );
    }

    if (kind === 'library') {
      // Libraries compile and are imported by other scripts; they cannot be instantiated on a chart.
      results.push({
        name: script.name,
        group: script.group,
        kind,
        compileOk,
        compileCodes,
        compileMs,
        runOk: compileOk,
        runMs: 0,
        liveMatchesFresh: true,
        deterministic: true,
        plots: 0,
        drawings: 0,
        alerts: 0,
        trades: null,
        issues,
      });
      continue;
    }

    const firstLive = await runLiveSequence(
      script.source,
      allBars,
      historyCount,
      ticks,
      security,
      libraries,
    );
    if (!firstLive.ok && firstLive.error !== null) {
      issues.push(`run 1: ${firstLive.error}`);
    }

    let liveMatchesFresh = false;
    let deterministic = false;

    if (firstLive.ok) {
      const fresh = await runFresh(
        script.source,
        firstLive.finalBars,
        firstLive.finalClock,
        security,
        libraries,
      );
      if (!fresh.ok) {
        issues.push(`fresh run: ${fresh.error ?? 'unknown error'}`);
      } else {
        const freshDiff = sameValue(firstLive.output, fresh.output, 'output');
        if (freshDiff === null) {
          liveMatchesFresh = true;
        } else {
          issues.push(`live vs fresh mismatch at ${freshDiff}`);
        }
      }

      const secondLive = await runLiveSequence(
        script.source,
        allBars,
        historyCount,
        ticks,
        security,
        libraries,
      );
      if (!secondLive.ok) {
        issues.push(`run 2: ${secondLive.error ?? 'unknown error'}`);
      } else {
        const repeatDiff = sameValue(firstLive.output, secondLive.output, 'output');
        if (repeatDiff === null && firstLive.alerts === secondLive.alerts) {
          deterministic = true;
        } else if (repeatDiff !== null) {
          issues.push(`determinism mismatch at ${repeatDiff}`);
        } else {
          issues.push(
            `determinism alert count mismatch (${firstLive.alerts} vs ${secondLive.alerts})`,
          );
        }
      }
    }

    const out = firstLive.output as {
      readonly plots?: readonly unknown[];
      readonly hlines?: readonly unknown[];
      readonly lines?: readonly unknown[];
      readonly labels?: readonly unknown[];
      readonly boxes?: readonly unknown[];
      readonly tables?: readonly unknown[];
      readonly linefills?: readonly unknown[];
      readonly polylines?: readonly unknown[];
      readonly strategy?: { readonly trades: readonly unknown[] } | null;
    } | null;

    const drawings =
      out === null
        ? 0
        : (out.hlines?.length ?? 0) +
          (out.lines?.length ?? 0) +
          (out.labels?.length ?? 0) +
          (out.boxes?.length ?? 0) +
          (out.tables?.length ?? 0) +
          (out.linefills?.length ?? 0) +
          (out.polylines?.length ?? 0);

    results.push({
      name: script.name,
      group: script.group,
      kind,
      compileOk,
      compileCodes,
      compileMs,
      runOk: firstLive.ok,
      runMs: firstLive.runMs,
      liveMatchesFresh,
      deterministic,
      plots: out?.plots?.length ?? 0,
      drawings,
      alerts: firstLive.alerts,
      trades: out?.strategy == null ? null : out.strategy.trades.length,
      issues,
    });
  }

  const passed = results.filter(
    (item) => item.compileOk && item.runOk && item.liveMatchesFresh && item.deterministic,
  ).length;
  const librariesCount = results.filter((item) => item.kind === 'library').length;

  return {
    bars: historyCount,
    ticks,
    totals: {
      scripts: results.length,
      passed,
      failed: results.length - passed,
      libraries: librariesCount,
    },
    scripts: results,
  };
}
