// The deadline wrapper (docs/pine-ts.md §i) tried on PineTS 0.13.1: the transpiled script is
// wrapped so each bar's start checks the clock, and the run is made with `runPretranspiled`. How
// late does a run stop after its deadline, for a script with many cheap bars and for one with a
// single long bar? And how long do long histories take, and does anything cap them?
//
//   node --expose-gc packages/pine-bridge/test/spike/deadline.ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { syntheticBars } from '@md/testkit/candles';
import { type Context, Indicator, PineTS } from 'pinets';
import { REPO_ROOT } from './corpus.ts';
import { SPIKE_TICKER, SpikeProvider } from './provider.ts';

/** Thrown by the wrapper at a bar's start once the run's deadline has passed. */
class DeadlineExceeded extends Error {
  readonly bar: number;
  constructor(bar: number) {
    super(`deadline passed at bar ${bar}`);
    this.bar = bar;
  }
}

async function wrapped(source: string, deadline: number): Promise<(ctx: Context) => unknown> {
  const indicator = new Indicator(source);
  await indicator.resolveImports(null);
  const inner = indicator.prepare().fn as (ctx: Context) => unknown;
  const fn = (ctx: Context): unknown => {
    if (performance.now() > deadline) throw new DeadlineExceeded(ctx.idx);
    return inner(ctx);
  };
  Object.assign(fn, { _pineVersion: (inner as { _pineVersion?: unknown })._pineVersion });
  return fn;
}

async function stopAfter(label: string, source: string, bars: number, budgetMs: number) {
  const pine = new PineTS(
    new SpikeProvider(syntheticBars(bars, { spacingMs: 3_600_000 }), '60'),
    SPIKE_TICKER,
    '60',
  );
  pine.setMaxLoops(100_000);
  const start = performance.now();
  const fn = await wrapped(source, start + budgetMs);
  let outcome: string;
  try {
    await pine.runPretranspiled(fn);
    outcome = 'finished';
  } catch (error) {
    outcome = error instanceof DeadlineExceeded ? `stopped at bar ${error.bar}` : String(error);
  }
  const took = performance.now() - start;
  process.stdout.write(
    `${label}: budget ${budgetMs} ms, ${outcome}, after ${took.toFixed(0)} ms (${(took - budgetMs).toFixed(0)} ms late)\n`,
  );
}

const heatmap = readFileSync(
  join(REPO_ROOT, 'packages', 'indicators', 'pine', 'liquidity-heatmap.pine'),
  'utf8',
);
await stopAfter('liquidity-heatmap, 5k bars', heatmap, 5_000, 200);
const longBar = [
  '//@version=6',
  'indicator("One long bar")',
  'var float total = 0.0',
  'if barstate.islast',
  '    for i = 0 to 2999',
  '        for j = 0 to 2999',
  '            total += math.sqrt(i * j)',
  'plot(total)',
].join('\n');
await stopAfter('nested loops on the last bar, 1k bars', longBar, 1_000, 50);

const ema = readFileSync(join(REPO_ROOT, 'packages', 'indicators', 'pine', 'ema.pine'), 'utf8');
for (const bars of [50_000, 100_000, 200_000]) {
  const gc = (globalThis as { gc?: () => void }).gc;
  gc?.();
  const before = process.memoryUsage().heapUsed;
  const pine = new PineTS(
    new SpikeProvider(syntheticBars(bars, { spacingMs: 60_000 }), '1'),
    SPIKE_TICKER,
    '1',
  );
  const start = performance.now();
  const ctx = await pine.run(new Indicator(ema));
  const took = performance.now() - start;
  gc?.();
  const heap = (process.memoryUsage().heapUsed - before) / 2 ** 20;
  const points = (ctx.plots as Record<string, { data: unknown[] }>).EMA?.data.length;
  process.stdout.write(
    `ema over ${bars} bars: ${took.toFixed(0)} ms, ${heap.toFixed(0)} MB kept, ${points} points, ${ctx.warnings.length} warnings\n`,
  );
}
