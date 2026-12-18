// K-09 Pine live-tick performance benchmark: measures every bundled indicator's live tick on
// 2,000 bars through the PineTS adapter against a per-tick budget.
// Liquidity Heatmap is a documented known exception (~1.9 s per full rebuild on 2,000 bars because
// its `var` collections disqualify `updateTail`); it is reported explicitly, never hidden.
//
// Usage:
//   node tools/pine-corpus/bench-ticks.ts [--bars 2000] [--ticks 5] [--budget-ms 500]
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fixed } from '@md/core/format';
import { createLibrarySource } from '@md/pine-bridge/data';
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import { CHART_THEME_DARK, type InstanceSpec, type SymbolInfo } from '@md/protocol/pine';
import { SyntheticSecurityData, syntheticBars, toBarBlock } from '@md/testkit/candles';

export const DEFAULT_BENCH_BARS = 2_000;
export const DEFAULT_BENCH_TICKS = 5;
/** Per-tick median budget in ms for bundled indicators (excluding documented known exceptions). */
export const DEFAULT_TICK_BUDGET_MS = 500;

/**
 * Documented exceptions whose full-rebuild cost on 2,000 bars exceeds the normal tick budget
 * (docs/pine-ts-parity.md, K-09). Reported prominently in the output, never skipped or hidden.
 */
export const KNOWN_SLOW_SCRIPTS: Readonly<
  Record<string, { readonly budgetMs: number; readonly reason: string }>
> = {
  'liquidity-heatmap': {
    budgetMs: 4_000,
    reason: 'var collections rebuild all 2,000 bars per tick (~1.9 s, docs/pine-ts-parity.md)',
  },
};

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};

export interface BundledTickResult {
  readonly name: string;
  readonly historyMs: number;
  readonly tickMedianMs: number;
  readonly tickMaxMs: number;
  readonly budgetMs: number;
  readonly knownException: string | null;
  readonly pass: boolean;
  readonly error: string | null;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.POSITIVE_INFINITY;
}

function formingBar(bar: Candle, part: number): Candle {
  const close = bar.open + (bar.close - bar.open) * part;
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

function loadBundledScripts(): readonly { readonly name: string; readonly source: string }[] {
  const dir = join(REPO_ROOT, 'packages', 'indicators', 'pine');
  return readdirSync(dir)
    .filter((file) => file.endsWith('.pine'))
    .sort()
    .map((file) => ({
      name: file.slice(0, -'.pine'.length),
      source: readFileSync(join(dir, file), 'utf8'),
    }));
}

function specFor(source: string): InstanceSpec {
  return {
    feed: 'chart',
    source,
    inputs: {},
    theme: CHART_THEME_DARK,
    alertMode: true,
    logs: false,
    styleOverrides: {},
    visibleRange: null,
  };
}

/** Measures every bundled indicator's live tick cost on `barCount` bars. */
export async function runBundledTickBench(options?: {
  readonly bars?: number;
  readonly ticks?: number;
  readonly budgetMs?: number;
}): Promise<BundledTickResult[]> {
  const barCount = options?.bars ?? DEFAULT_BENCH_BARS;
  const ticks = options?.ticks ?? DEFAULT_BENCH_TICKS;
  const defaultBudgetMs = options?.budgetMs ?? DEFAULT_TICK_BUDGET_MS;

  const allBars = syntheticBars(barCount + 2, { spacingMs: HOUR_MS });
  const historyBars = allBars.slice(0, barCount);
  const formingTarget = allBars[barCount];
  if (formingTarget === undefined) {
    throw new Error(`Expected at least ${barCount + 1} synthetic bars`);
  }
  const security = SyntheticSecurityData.over(allBars);
  const libraries = createLibrarySource({ list: () => [] });
  const scripts = loadBundledScripts();

  // Warm up PineTS once on the first script before recording timings.
  const first = scripts[0];
  if (first !== undefined) {
    const warm = createPineTsEngine({ security, libraries });
    await warm.createFeed('chart', SYMBOL, toBarBlock(historyBars));
    await warm.createInstance('warm', specFor(first.source));
    await warm.run('warm', { nowMs: formingTarget.openTime });
  }

  const results: BundledTickResult[] = [];
  for (const script of scripts) {
    const exception = KNOWN_SLOW_SCRIPTS[script.name];
    const budgetMs = exception?.budgetMs ?? defaultBudgetMs;
    const engine = createPineTsEngine({ security, libraries });

    await engine.createFeed(
      'chart',
      SYMBOL,
      toBarBlock([...historyBars, formingBar(formingTarget, 0.2)]),
    );
    const created = await engine.createInstance('inst', specFor(script.source));
    if (created.kind !== 'created') {
      results.push({
        name: script.name,
        historyMs: 0,
        tickMedianMs: 0,
        tickMaxMs: 0,
        budgetMs,
        knownException: exception?.reason ?? null,
        pass: false,
        error: `invalid: ${created.diagnostic.code}`,
      });
      continue;
    }

    let clock = formingTarget.openTime + MINUTE_MS;
    const histStart = performance.now();
    const firstRun = await engine.run('inst', { nowMs: clock });
    const historyMs = performance.now() - histStart;
    if (firstRun.kind !== 'output') {
      results.push({
        name: script.name,
        historyMs,
        tickMedianMs: 0,
        tickMaxMs: 0,
        budgetMs,
        knownException: exception?.reason ?? null,
        pass: false,
        error: `failed: ${firstRun.failure.code}`,
      });
      continue;
    }

    const tickTimes: number[] = [];
    let tickError: string | null = null;
    for (let t = 1; t <= ticks; t += 1) {
      const part = 0.2 + (0.7 * t) / ticks;
      clock += MINUTE_MS;
      const tickStart = performance.now();
      await engine.spliceFeed('chart', barCount, toBarBlock([formingBar(formingTarget, part)]));
      const tickRes = await engine.run('inst', { nowMs: clock });
      tickTimes.push(performance.now() - tickStart);
      if (tickRes.kind !== 'output') {
        tickError = `failed: ${tickRes.failure.code}`;
        break;
      }
    }

    const tickMedianMs = median(tickTimes);
    const tickMaxMs = tickTimes.length === 0 ? 0 : Math.max(...tickTimes);
    results.push({
      name: script.name,
      historyMs,
      tickMedianMs,
      tickMaxMs,
      budgetMs,
      knownException: exception?.reason ?? null,
      pass: tickError === null && tickMedianMs < budgetMs,
      error: tickError,
    });
  }

  return results;
}

export function renderTickBenchMarkdown(
  results: readonly BundledTickResult[],
  bars: number,
  ticks: number,
  defaultBudgetMs: number,
): string {
  const passed = results.filter((row) => row.pass).length;
  const exceptions = results.filter((row) => row.knownException !== null);
  const lines: string[] = [
    `# Pine live-tick performance (${bars} bars, ${ticks} ticks per script)`,
    '',
    `Default tick median budget: < ${defaultBudgetMs} ms. Passed: ${passed} of ${results.length}.`,
    '',
    '| Script | History run | Tick median | Tick max | Budget | Status | Note |',
    '| --- | ---: | ---: | ---: | ---: | --- | --- |',
  ];

  for (const row of results) {
    const status = row.error !== null ? `ERROR (${row.error})` : row.pass ? 'PASS' : 'OVER BUDGET';
    const note = row.knownException ?? '';
    lines.push(
      `| ${row.name} | ${fixed(row.historyMs, 1)} ms | ${fixed(row.tickMedianMs, 1)} ms | ${fixed(row.tickMaxMs, 1)} ms | < ${row.budgetMs} ms | ${status} | ${note} |`,
    );
  }

  if (exceptions.length > 0) {
    lines.push('', '## Known exceptions');
    for (const row of exceptions) {
      lines.push(
        `- **${row.name}**: median ${fixed(row.tickMedianMs, 1)} ms (max ${fixed(row.tickMaxMs, 1)} ms) — ${row.knownException}`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

function parseIntFlag(args: readonly string[], flag: string, fallback: number): number {
  const index = args.indexOf(flag);
  if (index === -1) return fallback;
  const raw = args[index + 1];
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new RangeError(`${flag} requires a positive integer`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const bars = parseIntFlag(args, '--bars', DEFAULT_BENCH_BARS);
  const ticks = parseIntFlag(args, '--ticks', DEFAULT_BENCH_TICKS);
  const budgetMs = parseIntFlag(args, '--budget-ms', DEFAULT_TICK_BUDGET_MS);

  const results = await runBundledTickBench({ bars, ticks, budgetMs });
  process.stdout.write(renderTickBenchMarkdown(results, bars, ticks, budgetMs));

  const failures = results.filter((row) => !row.pass);
  if (failures.length > 0) {
    process.stderr.write(
      `${failures.length} script(s) failed the live-tick budget: ${failures.map((f) => f.name).join(', ')}\n`,
    );
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
