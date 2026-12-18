import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { CORPUS_START_MS, Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

interface ReferenceStochastic {
  readonly k: readonly (number | null)[];
  readonly d: readonly (number | null)[];
}

function referenceSma(values: readonly (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let t = 0; t < values.length; t += 1) {
    if (t < length - 1) {
      out.push(null);
      continue;
    }
    let sum = 0;
    let valid = true;
    for (let j = 0; j < length; j += 1) {
      const value = values[t - j] ?? null;
      if (value === null) {
        valid = false;
        break;
      }
      sum += value;
    }
    out.push(valid ? sum / length : null);
  }
  return out;
}

function referenceStochastic(
  candles: readonly Candle[],
  kLength: number,
  kSmoothing: number,
  dLength: number,
): ReferenceStochastic {
  const raw: (number | null)[] = [];
  for (let t = 0; t < candles.length; t += 1) {
    if (t < kLength - 1) {
      raw.push(null);
      continue;
    }
    let highestHigh = Number.NEGATIVE_INFINITY;
    let lowestLow = Number.POSITIVE_INFINITY;
    for (let j = 0; j < kLength; j += 1) {
      const bar = candles[t - j];
      if (bar === undefined) continue;
      if (bar.high > highestHigh) highestHigh = bar.high;
      if (bar.low < lowestLow) lowestLow = bar.low;
    }
    const span = highestHigh - lowestLow;
    const close = candles[t]?.close ?? 0;
    raw.push(span === 0 ? null : (100 * (close - lowestLow)) / span);
  }
  const k = referenceSma(raw, kSmoothing);
  const d = referenceSma(k, dLength);
  return { k, d };
}

function seededSwingSeries(count: number, seed: bigint): Candle[] {
  const rng = new Lcg(seed);
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let price = 150;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = Math.max(open + Math.sin(i * 0.21) * 5.0 + (rng.next() - 0.5) * 6.0, 5);
    const high = Math.max(open, close) + 0.5 + rng.next() * 3.0;
    const low = Math.max(Math.min(open, close) - 0.5 - rng.next() * 3.0, 1);
    out.push({
      openTime: CORPUS_START_MS + i * spacingMs,
      closeTime: CORPUS_START_MS + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume: 100 + rng.next() * 800,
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

describe('stochastic', () => {
  const source = BUNDLED_SOURCES.stochastic;
  const series: ReadonlyArray<{ readonly name: string; readonly bars: readonly Candle[] }> = [
    { name: 'syntheticBars', bars: syntheticBars(400, { spacingMs: 3_600_000 }) },
    { name: 'seededSwing', bars: seededSwingSeries(240, 0x33cc_44dd_55ee_66ffn) },
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly kLength: number;
    readonly kSmoothing: number;
    readonly dLength: number;
    readonly upperLevel: number;
    readonly lowerLevel: number;
    readonly pinetsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'defaults',
      kLength: 14,
      kSmoothing: 3,
      dLength: 3,
      upperLevel: 80,
      lowerLevel: 20,
      pinetsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default inputs',
      kLength: 9,
      kSmoothing: 4,
      dLength: 5,
      upperLevel: 75,
      lowerLevel: 25,
      pinetsInputs: {
        kLength: 9,
        kSmoothing: 4,
        dLength: 5,
        upperLevel: 75,
        lowerLevel: 25,
      },
      adapterInputs: {
        kLength: { kind: 'int', value: 9 },
        kSmoothing: { kind: 'int', value: 4 },
        dLength: { kind: 'int', value: 5 },
        upperLevel: { kind: 'int', value: 75 },
        lowerLevel: { kind: 'int', value: 25 },
      },
    },
  ];

  for (const dataset of series) {
    for (const testCase of cases) {
      it(`matches reference on ${dataset.name} with ${testCase.label}`, async () => {
        const ref = referenceStochastic(
          dataset.bars,
          testCase.kLength,
          testCase.kSmoothing,
          testCase.dLength,
        );
        const kWarmup = testCase.kLength + testCase.kSmoothing - 2;
        const dWarmup = kWarmup + testCase.dLength - 1;

        const pineTs = await runOnPineTs(source, dataset.bars, testCase.pinetsInputs);
        assertMatches(
          pineTs.plots.get('%K') ?? [],
          ref.k,
          kWarmup,
          `PineTS %K (${dataset.name}, ${testCase.label})`,
        );
        assertMatches(
          pineTs.plots.get('%D') ?? [],
          ref.d,
          dWarmup,
          `PineTS %D (${dataset.name}, ${testCase.label})`,
        );

        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `stoch-${dataset.name}-${testCase.kLength}`,
          dataset.bars,
          source,
          testCase.adapterInputs,
        );
        expect(adapter.error).toBeNull();
        expect(adapter.output.hlines.map((line) => line.value)).toEqual([
          testCase.upperLevel,
          50,
          testCase.lowerLevel,
        ]);
        assertMatches(
          adapterPlot(adapter.output.plots, '%K'),
          ref.k,
          kWarmup,
          `adapter %K (${dataset.name}, ${testCase.label})`,
        );
        assertMatches(
          adapterPlot(adapter.output.plots, '%D'),
          ref.d,
          dWarmup,
          `adapter %D (${dataset.name}, ${testCase.label})`,
        );
      });
    }
  }

  it('produces no value when highest high equals lowest low', async () => {
    const spacingMs = 3_600_000;
    const flat: Candle[] = Array.from({ length: 20 }, (_, i) => ({
      openTime: CORPUS_START_MS + i * spacingMs,
      closeTime: CORPUS_START_MS + (i + 1) * spacingMs - 1,
      open: 100,
      high: 100,
      low: 100,
      close: 100,
      volume: 100,
    }));

    const pineTs = await runOnPineTs(source, flat, { kLength: 5, kSmoothing: 1, dLength: 1 });
    const engine = createPineTsEngine();
    const adapter = await runScript(engine, 'stoch-flat', flat, source, {
      kLength: { kind: 'int', value: 5 },
      kSmoothing: { kind: 'int', value: 1 },
      dLength: { kind: 'int', value: 1 },
    });
    expect(adapter.error).toBeNull();

    for (let i = 0; i < flat.length; i += 1) {
      expect(pineTs.plots.get('%K')?.[i], `PineTS flat %K bar ${i}`).toBeNull();
      expect(adapterPlot(adapter.output.plots, '%K')[i], `adapter flat %K bar ${i}`).toBeNull();
    }
  });
});
