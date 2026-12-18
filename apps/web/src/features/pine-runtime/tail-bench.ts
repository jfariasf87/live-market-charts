// The live tail splice benchmark of a chart's scripts (the Astra review's tenth finding): the
// newest candle's close moves, `PineBars` turns that into the engine feed's operation, and the
// revision the runtime asks a run by is read (`runRevision`), over 2,000 and 100,000 bars. The UI
// thread's part of a tick, before a worker runs a script or a canvas paints. 100 ticks are timed
// after 30 that warm up, as the review timed them. Prints a table, and fails (exit code 1) when a
// p95 is over its budget. Not a test: wall-clock times flake under a busy machine.
//
//   node apps/web/src/features/pine-runtime/tail-bench.ts
import { BAR_OFFSET } from '@md/chart/api';
import { fixed } from '@md/core/format';
import { BAR_STRIDE } from '@md/protocol/base';
import { PineBars } from './bars.ts';
import { runRevision } from './rules.ts';

/** A tick may take this long at the p95, whatever the history: a frame has 16 ms for all of it. */
const P95_BUDGET_MS = 0.5;
const WARMUP_TICKS = 30;
const MEASURED_TICKS = 100;
const HOUR = 3_600_000;
const SOURCE = '//@version=6\nindicator("Plain", overlay = true)\nplot(close)\n';

interface MinimalProcess {
  readonly stdout?: { write(chunk: string): void };
  exitCode?: number;
}

/** `count` hourly candles swinging around a slow climb. */
function candles(count: number): Float64Array {
  const block = new Float64Array(count * BAR_STRIDE);
  for (let index = 0; index < count; index += 1) {
    const close = 100 + Math.sin(index * 0.7) * 20 + index * 0.01;
    const bar = [index * HOUR, (index + 1) * HOUR - 1, close - 1, close + 2, close - 3, close, 10];
    block.set(bar, index * BAR_STRIDE);
  }
  return block;
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? Number.POSITIVE_INFINITY;
}

/** Each tick's time, in milliseconds, over `count` bars. */
function ticks(count: number): number[] {
  const block = candles(count);
  const bars = new PineBars();
  bars.reshape({ constructed: null, cap: null }, block, 0);
  const close = (count - 1) * BAR_STRIDE + BAR_OFFSET.close;
  const times: number[] = [];
  let versions = 0;
  for (let tick = 0; tick < WARMUP_TICKS + MEASURED_TICKS; tick += 1) {
    block[close] = 100 + (tick % 7);
    const start = performance.now();
    bars.update({ kind: 'bars', from: count - 1 }, block, 0);
    versions += runRevision(bars, SOURCE, null, 0).candles;
    const took = performance.now() - start;
    if (tick >= WARMUP_TICKS) times.push(took);
  }
  if (versions <= 0) throw new Error('No tick moved the bars.');
  return times;
}

const proc = (globalThis as { readonly process?: MinimalProcess }).process;
const rows = [2_000, 100_000].map((count) => {
  const times = ticks(count);
  const p95 = percentile(times, 95);
  return {
    count,
    p50: percentile(times, 50),
    p95,
    max: Math.max(...times),
    pass: p95 < P95_BUDGET_MS,
  };
});
const lines = [
  '# A live tail splice of a chart’s scripts (F-20, the Astra review’s tenth finding)',
  '',
  '| Bars | p50 | p95 | max | Budget | Result |',
  '| ---: | ---: | ---: | ---: | ---: | --- |',
  ...rows.map(
    (row) =>
      `| ${row.count.toLocaleString('en')} | ${fixed(row.p50, 3)} ms | ${fixed(row.p95, 3)} ms | ${fixed(row.max, 3)} ms | < ${P95_BUDGET_MS} ms | ${row.pass ? 'PASS' : 'FAIL'} |`,
  ),
  '',
];
proc?.stdout?.write(`${lines.join('\n')}\n`);
if (rows.some((row) => !row.pass) && proc !== undefined) proc.exitCode = 1;
