import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { CORPUS_START_MS, Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

type SourceName = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'hlcc4' | 'ohlc4';

interface ReferenceMacd {
  readonly macd: readonly (number | null)[];
  readonly signal: readonly (number | null)[];
  readonly histogram: readonly (number | null)[];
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

function referenceEma(values: readonly (number | null)[], length: number): (number | null)[] {
  const alpha = 2 / (length + 1);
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
      prev = alpha * value + (1 - alpha) * prev;
      out.push(prev);
    }
  }
  return out;
}

function referenceMacd(
  candles: readonly Candle[],
  fastLength: number,
  slowLength: number,
  signalLength: number,
  source: SourceName,
): ReferenceMacd {
  const src = candles.map((candle) => sourceValue(candle, source));
  const fast = referenceEma(src, fastLength);
  const slow = referenceEma(src, slowLength);
  const macd = src.map((_, i) => {
    const f = fast[i] ?? null;
    const s = slow[i] ?? null;
    return f === null || s === null ? null : f - s;
  });
  const signal = referenceEma(macd, signalLength);
  const histogram = macd.map((m, i) => {
    const sig = signal[i] ?? null;
    return m === null || sig === null ? null : m - sig;
  });
  return { macd, signal, histogram };
}

function seededTrendSeries(count: number, seed: bigint): Candle[] {
  const rng = new Lcg(seed);
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let price = 80;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const cycle = Math.sin(i * 0.11) * 2.2 - Math.cos(i * 0.03) * 1.4;
    const close = Math.max(open + cycle + (rng.next() - 0.5) * 4.0, 2);
    const high = Math.max(open, close) + rng.next() * 2.5;
    const low = Math.max(Math.min(open, close) - rng.next() * 2.5, 0.5);
    out.push({
      openTime: CORPUS_START_MS + i * spacingMs,
      closeTime: CORPUS_START_MS + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume: 300 + rng.next() * 900,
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

describe('macd', () => {
  const source = BUNDLED_SOURCES.macd;
  const series: ReadonlyArray<{ readonly name: string; readonly bars: readonly Candle[] }> = [
    { name: 'syntheticBars', bars: syntheticBars(400, { spacingMs: 3_600_000 }) },
    { name: 'seededTrend', bars: seededTrendSeries(240, 0x22bb_33cc_44dd_55een) },
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly fastLength: number;
    readonly slowLength: number;
    readonly signalLength: number;
    readonly src: SourceName;
    readonly pinetsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'defaults',
      fastLength: 12,
      slowLength: 26,
      signalLength: 9,
      src: 'close',
      pinetsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default inputs',
      fastLength: 5,
      slowLength: 13,
      signalLength: 4,
      src: 'hlc3',
      pinetsInputs: { fastLength: 5, slowLength: 13, signalLength: 4, source: 'hlc3' },
      adapterInputs: {
        fastLength: { kind: 'int', value: 5 },
        slowLength: { kind: 'int', value: 13 },
        signalLength: { kind: 'int', value: 4 },
        source: { kind: 'source', value: 'hlc3' },
      },
    },
  ];

  for (const dataset of series) {
    for (const testCase of cases) {
      it(`matches reference on ${dataset.name} with ${testCase.label}`, async () => {
        const ref = referenceMacd(
          dataset.bars,
          testCase.fastLength,
          testCase.slowLength,
          testCase.signalLength,
          testCase.src,
        );
        const macdWarmup = Math.max(testCase.fastLength, testCase.slowLength) - 1;
        const signalWarmup = macdWarmup + testCase.signalLength - 1;

        const pineTs = await runOnPineTs(source, dataset.bars, testCase.pinetsInputs);
        assertMatches(
          pineTs.plots.get('MACD') ?? [],
          ref.macd,
          macdWarmup,
          `PineTS MACD (${dataset.name}, ${testCase.label})`,
        );
        assertMatches(
          pineTs.plots.get('Signal') ?? [],
          ref.signal,
          signalWarmup,
          `PineTS Signal (${dataset.name}, ${testCase.label})`,
        );
        assertMatches(
          pineTs.plots.get('Histogram') ?? [],
          ref.histogram,
          signalWarmup,
          `PineTS Histogram (${dataset.name}, ${testCase.label})`,
        );

        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `macd-${dataset.name}-${testCase.fastLength}`,
          dataset.bars,
          source,
          testCase.adapterInputs,
        );
        expect(adapter.error).toBeNull();
        expect(adapter.output.hlines.map((line) => line.value)).toEqual([0]);
        assertMatches(
          adapterPlot(adapter.output.plots, 'MACD'),
          ref.macd,
          macdWarmup,
          `adapter MACD (${dataset.name}, ${testCase.label})`,
        );
        assertMatches(
          adapterPlot(adapter.output.plots, 'Signal'),
          ref.signal,
          signalWarmup,
          `adapter Signal (${dataset.name}, ${testCase.label})`,
        );
        assertMatches(
          adapterPlot(adapter.output.plots, 'Histogram'),
          ref.histogram,
          signalWarmup,
          `adapter Histogram (${dataset.name}, ${testCase.label})`,
        );
      });
    }
  }
});
