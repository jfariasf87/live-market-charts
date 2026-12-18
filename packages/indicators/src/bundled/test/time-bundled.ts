// Times each bundled indicator's first run through the app's engine (the PineTS adapter), on
// 5,000 and 20,000 hourly synthetic bars, the newest 300 of them in view, and prints a table. Other
// series a script asks for (`request.*`) come from the testkit's synthetic markets, made once and
// kept, so the time is the script's and not the making of its data. A bundled script must run in
// under 200 ms on 5,000 bars (docs/indicators.md, Timings).
// Usage:
//   node packages/indicators/src/bundled/test/time-bundled.ts            # every bundled indicator
//   node packages/indicators/src/bundled/test/time-bundled.ts vwap ema   # these ids
import { performance } from 'node:perf_hooks';
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import { CHART_THEME_DARK, type SecurityDataSource, type SymbolInfo } from '@md/protocol/pine';
import { SyntheticSecurityData, syntheticBars, toBarBlock } from '@md/testkit/candles';
import { BUNDLED_SOURCES, type BundledSourceId } from '../sources/index.ts';

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};
const SIZES = [5_000, 20_000] as const;
/** The best of this many runs, so a pause of the machine's is not the script's. */
const RUNS = 5;
const IN_VIEW = 300;

async function timeOne(id: BundledSourceId, count: number): Promise<number> {
  const bars = syntheticBars(count, { spacingMs: 3_600_000 });
  const synthetic = SyntheticSecurityData.over(bars);
  const made = new Map<string, Promise<Float64Array | null>>();
  const security: SecurityDataSource = {
    candles(request) {
      const key = `${request.symbol} ${request.intervalSeconds}`;
      const known = made.get(key) ?? synthetic.candles(request);
      made.set(key, known);
      return known;
    },
  };
  const engine = createPineTsEngine({ security });
  await engine.createFeed('feed', SYMBOL, toBarBlock(bars));
  const last = bars.at(-1);
  const left = bars.at(-IN_VIEW);
  if (last === undefined || left === undefined) throw new Error('No bars to time.');
  let best = Number.POSITIVE_INFINITY;
  for (let run = 0; run < RUNS; run += 1) {
    const instanceId = `${id}-${run}`;
    const created = await engine.createInstance(instanceId, {
      feed: 'feed',
      source: BUNDLED_SOURCES[id],
      inputs: {},
      theme: CHART_THEME_DARK,
      alertMode: false,
      logs: false,
      styleOverrides: {},
      visibleRange: [left.openTime, last.openTime],
    });
    if (created.kind !== 'created') throw new Error(`${id} did not start: ${created.kind}`);
    const began = performance.now();
    const result = await engine.run(instanceId, { nowMs: last.closeTime });
    const took = performance.now() - began;
    if (result.kind !== 'output' || result.error !== null) {
      throw new Error(`${id} failed on ${count} bars: ${JSON.stringify(result).slice(0, 300)}`);
    }
    best = Math.min(best, took);
    await engine.dropInstance(instanceId);
  }
  await engine.dropFeed('feed');
  return best;
}

const asked = process.argv.slice(2);
const ids = (Object.keys(BUNDLED_SOURCES) as BundledSourceId[]).filter(
  (id) => asked.length === 0 || asked.includes(id),
);
process.stdout.write(`| Indicator | ${SIZES.map((size) => `${size} bars, ms`).join(' | ')} |\n`);
process.stdout.write(`| --- | ${SIZES.map(() => '---:').join(' | ')} |\n`);
for (const id of ids) {
  const cells: string[] = [];
  for (const size of SIZES) cells.push(String(Math.round(await timeOne(id, size))));
  process.stdout.write(`| ${id} | ${cells.join(' | ')} |\n`);
}
