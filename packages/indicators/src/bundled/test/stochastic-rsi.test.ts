import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { CORPUS_START_MS, Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

type SourceName = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'hlcc4' | 'ohlc4';

interface ReferenceStochRsi {
  readonly k: readonly (number | null)[];
  readonly d: readonly (number | null)[];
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

function referenceRma(values: readonly (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  let count = 0;
  let prev: number | null = null;

  for (const value of values) {
    if (value === null) {
      out.push(null);
      continue;
    }
    if (prev === null) {
      sum += value;
      count += 1;
      if (count < length) {
        out.push(null);
      } else {
        prev = sum / length;
        out.push(prev);
      }
    } else {
      prev = (prev * (length - 1) + value) / length;
      out.push(prev);
    }
  }
  return out;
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

function referenceStochRsi(
  candles: readonly Candle[],
  rsiLength: number,
  stochLength: number,
  kSmoothing: number,
  dLength: number,
  source: SourceName,
): ReferenceStochRsi {
  const src = candles.map((candle) => sourceValue(candle, source));
  const gains: (number | null)[] = [null];
  const losses: (number | null)[] = [null];
  for (let t = 1; t < src.length; t += 1) {
    const diff = (src[t] ?? 0) - (src[t - 1] ?? 0);
    gains.push(Math.max(diff, 0));
    losses.push(Math.max(-diff, 0));
  }
  const avgGain = referenceRma(gains, rsiLength);
  const avgLoss = referenceRma(losses, rsiLength);

  const rsi: (number | null)[] = src.map((_, t) => {
    const up = avgGain[t] ?? null;
    const down = avgLoss[t] ?? null;
    if (up === null || down === null) return null;
    if (down === 0) return 100;
    if (up === 0) return 0;
    return 100 - 100 / (1 + up / down);
  });

  const raw: (number | null)[] = [];
  for (let t = 0; t < rsi.length; t += 1) {
    if (t < stochLength - 1) {
      raw.push(null);
      continue;
    }
    let highest = Number.NEGATIVE_INFINITY;
    let lowest = Number.POSITIVE_INFINITY;
    let valid = true;
    for (let j = 0; j < stochLength; j += 1) {
      const value = rsi[t - j] ?? null;
      if (value === null) {
        valid = false;
        break;
      }
      if (value > highest) highest = value;
      if (value < lowest) lowest = value;
    }
    const current = rsi[t] ?? null;
    const span = highest - lowest;
    if (!valid || current === null || span === 0) {
      raw.push(null);
    } else {
      raw.push((100 * (current - lowest)) / span);
    }
  }

  const k = referenceSma(raw, kSmoothing);
  const d = referenceSma(k, dLength);
  return { k, d };
}

function seededOscillationSeries(count: number, seed: bigint): Candle[] {
  const rng = new Lcg(seed);
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let price = 120;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = Math.max(open + Math.cos(i * 0.19) * 4.0 + (rng.next() - 0.5) * 5.0, 5);
    const high = Math.max(open, close) + rng.next() * 2.5;
    const low = Math.max(Math.min(open, close) - rng.next() * 2.5, 1);
    out.push({
      openTime: CORPUS_START_MS + i * spacingMs,
      closeTime: CORPUS_START_MS + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume: 150 + rng.next() * 700,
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

describe('stochastic-rsi', () => {
  const source = BUNDLED_SOURCES['stochastic-rsi'];
  const series: ReadonlyArray<{ readonly name: string; readonly bars: readonly Candle[] }> = [
    { name: 'syntheticBars', bars: syntheticBars(400, { spacingMs: 3_600_000 }) },
    { name: 'seededOscillation', bars: seededOscillationSeries(240, 0x44dd_55ee_66ff_7700n) },
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly rsiLength: number;
    readonly stochLength: number;
    readonly kSmoothing: number;
    readonly dLength: number;
    readonly src: SourceName;
    readonly pinetsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'defaults',
      rsiLength: 14,
      stochLength: 14,
      kSmoothing: 3,
      dLength: 3,
      src: 'close',
      pinetsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default inputs',
      rsiLength: 7,
      stochLength: 10,
      kSmoothing: 4,
      dLength: 5,
      src: 'ohlc4',
      pinetsInputs: {
        rsiLength: 7,
        stochLength: 10,
        kSmoothing: 4,
        dLength: 5,
        source: 'ohlc4',
      },
      adapterInputs: {
        rsiLength: { kind: 'int', value: 7 },
        stochLength: { kind: 'int', value: 10 },
        kSmoothing: { kind: 'int', value: 4 },
        dLength: { kind: 'int', value: 5 },
        source: { kind: 'source', value: 'ohlc4' },
      },
    },
  ];

  for (const dataset of series) {
    for (const testCase of cases) {
      it(`matches reference on ${dataset.name} with ${testCase.label}`, async () => {
        const ref = referenceStochRsi(
          dataset.bars,
          testCase.rsiLength,
          testCase.stochLength,
          testCase.kSmoothing,
          testCase.dLength,
          testCase.src,
        );
        const kWarmup = testCase.rsiLength + testCase.stochLength + testCase.kSmoothing - 2;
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
          `stochrsi-${dataset.name}-${testCase.rsiLength}`,
          dataset.bars,
          source,
          testCase.adapterInputs,
        );
        expect(adapter.error).toBeNull();
        expect(adapter.output.hlines.map((line) => line.value)).toEqual([80, 50, 20]);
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
});
