import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { CORPUS_START_MS, Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

function referenceWilliamsR(candles: readonly Candle[], length: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let t = 0; t < candles.length; t += 1) {
    if (t < length - 1) {
      out.push(null);
      continue;
    }
    let highestHigh = Number.NEGATIVE_INFINITY;
    let lowestLow = Number.POSITIVE_INFINITY;
    for (let j = 0; j < length; j += 1) {
      const bar = candles[t - j];
      if (bar === undefined) continue;
      if (bar.high > highestHigh) highestHigh = bar.high;
      if (bar.low < lowestLow) lowestLow = bar.low;
    }
    const span = highestHigh - lowestLow;
    const close = candles[t]?.close ?? 0;
    out.push(span === 0 ? null : (-100 * (highestHigh - close)) / span);
  }
  return out;
}

function seededRangeSeries(count: number, seed: bigint): Candle[] {
  const rng = new Lcg(seed);
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let price = 320;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = Math.max(open + Math.sin(i * 0.25) * 7.0 + (rng.next() - 0.5) * 8.0, 10);
    const high = Math.max(open, close) + 0.5 + rng.next() * 4.0;
    const low = Math.max(Math.min(open, close) - 0.5 - rng.next() * 4.0, 2);
    out.push({
      openTime: CORPUS_START_MS + i * spacingMs,
      closeTime: CORPUS_START_MS + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume: 150 + rng.next() * 1100,
    });
    price = close;
  }
  return out;
}

function adapterPlot(
  plots: readonly { readonly title: string | null; readonly values: Float64Array }[],
  title: string,
): (number | null)[] {
  const plot = plots.find((candidate) => candidate.title === title);
  expect(plot, `missing adapter plot ${title}`).toBeDefined();
  return Array.from(plot?.values ?? [], (value) => (Number.isFinite(value) ? value : null));
}

function assertMatches(
  actual: readonly (number | null)[],
  expected: readonly (number | null)[],
  warmupBars: number,
  label: string,
): void {
  expect(actual.length, `${label} length`).toBe(expected.length);
  for (let i = 0; i < expected.length; i += 1) {
    if (i < warmupBars) {
      expect(actual[i], `${label} warmup bar ${i}`).toBeNull();
    } else {
      expect(actual[i], `${label} bar ${i} finite`).not.toBeNull();
      expectNear(actual[i] ?? null, expected[i] ?? null, `${label} bar ${i}`);
    }
  }
}

describe('williams-r', () => {
  const source = BUNDLED_SOURCES['williams-r'];
  const series: ReadonlyArray<{ readonly name: string; readonly bars: readonly Candle[] }> = [
    { name: 'syntheticBars', bars: syntheticBars(400, { spacingMs: 3_600_000 }) },
    { name: 'seededRange', bars: seededRangeSeries(240, 0x66ff_7700_8811_9922n) },
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly length: number;
    readonly pinetsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'defaults',
      length: 14,
      pinetsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default inputs',
      length: 9,
      pinetsInputs: { length: 9 },
      adapterInputs: { length: { kind: 'int', value: 9 } },
    },
  ];

  for (const dataset of series) {
    for (const testCase of cases) {
      it(`matches reference on ${dataset.name} with ${testCase.label}`, async () => {
        const ref = referenceWilliamsR(dataset.bars, testCase.length);
        const warmup = testCase.length - 1;

        const pineTs = await runOnPineTs(source, dataset.bars, testCase.pinetsInputs);
        assertMatches(
          pineTs.plots.get('%R') ?? [],
          ref,
          warmup,
          `PineTS %R (${dataset.name}, ${testCase.label})`,
        );

        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `wr-${dataset.name}-${testCase.length}`,
          dataset.bars,
          source,
          testCase.adapterInputs,
        );
        expect(adapter.error).toBeNull();
        expect(adapter.output.hlines.map((line) => line.value)).toEqual([-20, -50, -80]);
        assertMatches(
          adapterPlot(adapter.output.plots, '%R'),
          ref,
          warmup,
          `adapter %R (${dataset.name}, ${testCase.label})`,
        );
      });
    }
  }
});
