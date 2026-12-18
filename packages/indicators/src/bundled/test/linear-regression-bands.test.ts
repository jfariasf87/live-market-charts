import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { CORPUS_START_MS, Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

type SourceName = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'hlcc4' | 'ohlc4';

interface ReferenceBands {
  readonly regression: readonly (number | null)[];
  readonly upper: readonly (number | null)[];
  readonly lower: readonly (number | null)[];
}

function sourceValue(candle: Candle, source: SourceName): number {
  switch (source) {
    case 'open':
      return candle.open;
    case 'high':
      return candle.high;
    case 'low':
      return candle.low;
    case 'close':
      return candle.close;
    case 'hl2':
      return (candle.high + candle.low) / 2;
    case 'hlc3':
      return (candle.high + candle.low + candle.close) / 3;
    case 'hlcc4':
      return (candle.high + candle.low + 2 * candle.close) / 4;
    case 'ohlc4':
      return (candle.open + candle.high + candle.low + candle.close) / 4;
  }
}

function referenceLinearRegressionBands(
  candles: readonly Candle[],
  length: number,
  source: SourceName,
  mult: number,
): ReferenceBands {
  const values = candles.map((candle) => sourceValue(candle, source));
  const regression: (number | null)[] = [];
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  const xMean = (length - 1) / 2;

  for (let t = 0; t < values.length; t += 1) {
    if (t < length - 1) {
      regression.push(null);
      upper.push(null);
      lower.push(null);
      continue;
    }

    let sumY = 0;
    for (let j = 0; j < length; j += 1) {
      sumY += values[t - length + 1 + j] ?? 0;
    }
    const yMean = sumY / length;

    let sxx = 0;
    let sxy = 0;
    for (let j = 0; j < length; j += 1) {
      const dx = j - xMean;
      const dy = (values[t - length + 1 + j] ?? 0) - yMean;
      sxx += dx * dx;
      sxy += dx * dy;
    }

    const slope = sxy / sxx;
    const intercept = yMean - slope * xMean;
    const current = intercept + slope * (length - 1);

    let sse = 0;
    for (let j = 0; j < length; j += 1) {
      const predicted = intercept + slope * j;
      const residual = (values[t - length + 1 + j] ?? 0) - predicted;
      sse += residual * residual;
    }

    const dev = Math.sqrt(sse / length);
    regression.push(current);
    upper.push(current + mult * dev);
    lower.push(current - mult * dev);
  }

  return { regression, upper, lower };
}

function seededWaveSeries(count: number, seed: bigint): Candle[] {
  const rng = new Lcg(seed);
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let price = 240;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const drift = Math.sin(i * 0.08) * 3.5 + (rng.next() - 0.48) * 9.0;
    const close = Math.max(open + drift, 5);
    const high = Math.max(open, close) + rng.next() * 4.5;
    const low = Math.max(Math.min(open, close) - rng.next() * 4.5, 1);
    out.push({
      openTime: CORPUS_START_MS + i * spacingMs,
      closeTime: CORPUS_START_MS + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume: 200 + rng.next() * 1500,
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

describe('linear-regression-bands', () => {
  const source = BUNDLED_SOURCES['linear-regression-bands'];
  const series: ReadonlyArray<{ readonly name: string; readonly bars: readonly Candle[] }> = [
    { name: 'syntheticBars', bars: syntheticBars(400, { spacingMs: 3_600_000 }) },
    { name: 'seededWave', bars: seededWaveSeries(240, 0x11aa_22bb_33cc_44ddn) },
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly length: number;
    readonly src: SourceName;
    readonly mult: number;
    readonly pinetsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'defaults',
      length: 100,
      src: 'close',
      mult: 2.0,
      pinetsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default inputs',
      length: 25,
      src: 'hl2',
      mult: 1.5,
      pinetsInputs: { length: 25, source: 'hl2', mult: 1.5 },
      adapterInputs: {
        length: { kind: 'int', value: 25 },
        source: { kind: 'source', value: 'hl2' },
        mult: { kind: 'float', value: 1.5 },
      },
    },
  ];

  for (const dataset of series) {
    for (const testCase of cases) {
      it(`matches reference on ${dataset.name} with ${testCase.label}`, async () => {
        const ref = referenceLinearRegressionBands(
          dataset.bars,
          testCase.length,
          testCase.src,
          testCase.mult,
        );
        const warmup = testCase.length - 1;

        const pineTs = await runOnPineTs(source, dataset.bars, testCase.pinetsInputs);
        assertMatches(
          pineTs.plots.get('Regression') ?? [],
          ref.regression,
          warmup,
          `PineTS Regression (${dataset.name}, ${testCase.label})`,
        );
        assertMatches(
          pineTs.plots.get('Upper') ?? [],
          ref.upper,
          warmup,
          `PineTS Upper (${dataset.name}, ${testCase.label})`,
        );
        assertMatches(
          pineTs.plots.get('Lower') ?? [],
          ref.lower,
          warmup,
          `PineTS Lower (${dataset.name}, ${testCase.label})`,
        );

        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `lrb-${dataset.name}-${testCase.length}`,
          dataset.bars,
          source,
          testCase.adapterInputs,
        );
        expect(adapter.error).toBeNull();
        assertMatches(
          adapterPlot(adapter.output.plots, 'Regression'),
          ref.regression,
          warmup,
          `adapter Regression (${dataset.name}, ${testCase.label})`,
        );
        assertMatches(
          adapterPlot(adapter.output.plots, 'Upper'),
          ref.upper,
          warmup,
          `adapter Upper (${dataset.name}, ${testCase.label})`,
        );
        assertMatches(
          adapterPlot(adapter.output.plots, 'Lower'),
          ref.lower,
          warmup,
          `adapter Lower (${dataset.name}, ${testCase.label})`,
        );
      });
    }
  }

  it('has zero residual bandwidth on an exact linear series', async () => {
    const spacingMs = 3_600_000;
    const linear: Candle[] = Array.from({ length: 30 }, (_, i) => {
      const c = 50 + 2.5 * i;
      return {
        openTime: CORPUS_START_MS + i * spacingMs,
        closeTime: CORPUS_START_MS + (i + 1) * spacingMs - 1,
        open: c,
        high: c + 1,
        low: c - 1,
        close: c,
        volume: 500,
      };
    });

    const pineTs = await runOnPineTs(source, linear, { length: 10, mult: 2.0 });
    const engine = createPineTsEngine();
    const adapter = await runScript(engine, 'lrb-linear', linear, source, {
      length: { kind: 'int', value: 10 },
      mult: { kind: 'float', value: 2.0 },
    });
    expect(adapter.error).toBeNull();

    const tsReg = pineTs.plots.get('Regression') ?? [];
    const tsUpper = pineTs.plots.get('Upper') ?? [];
    const tsLower = pineTs.plots.get('Lower') ?? [];
    const wReg = adapterPlot(adapter.output.plots, 'Regression');
    const wUpper = adapterPlot(adapter.output.plots, 'Upper');
    const wLower = adapterPlot(adapter.output.plots, 'Lower');

    for (let i = 9; i < linear.length; i += 1) {
      const expected = linear[i]?.close ?? 0;
      expectNear(tsReg[i] ?? null, expected, `PineTS linear reg bar ${i}`);
      expectNear(tsUpper[i] ?? null, expected, `PineTS linear upper bar ${i}`);
      expectNear(tsLower[i] ?? null, expected, `PineTS linear lower bar ${i}`);
      expectNear(wReg[i] ?? null, expected, `adapter linear reg bar ${i}`);
      expectNear(wUpper[i] ?? null, expected, `adapter linear upper bar ${i}`);
      expectNear(wLower[i] ?? null, expected, `adapter linear lower bar ${i}`);
    }
  });
});
