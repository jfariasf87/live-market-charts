import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { CORPUS_START_MS, Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

type SourceName = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'hlcc4' | 'ohlc4';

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

function referenceCci(
  candles: readonly Candle[],
  length: number,
  source: SourceName,
): (number | null)[] {
  const src = candles.map((candle) => sourceValue(candle, source));
  const out: (number | null)[] = [];

  for (let t = 0; t < src.length; t += 1) {
    if (t < length - 1) {
      out.push(null);
      continue;
    }
    let sum = 0;
    for (let j = 0; j < length; j += 1) {
      sum += src[t - j] ?? 0;
    }
    const sma = sum / length;
    let absDevSum = 0;
    for (let j = 0; j < length; j += 1) {
      absDevSum += Math.abs((src[t - j] ?? 0) - sma);
    }
    const meanDev = absDevSum / length;
    out.push(meanDev === 0 ? null : ((src[t] ?? 0) - sma) / (0.015 * meanDev));
  }
  return out;
}

function seededChannelSeries(count: number, seed: bigint): Candle[] {
  const rng = new Lcg(seed);
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let price = 60;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = Math.max(open + Math.sin(i * 0.14) * 3.0 + (rng.next() - 0.5) * 4.5, 4);
    const high = Math.max(open, close) + rng.next() * 2.0;
    const low = Math.max(Math.min(open, close) - rng.next() * 2.0, 1);
    out.push({
      openTime: CORPUS_START_MS + i * spacingMs,
      closeTime: CORPUS_START_MS + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume: 250 + rng.next() * 600,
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

describe('cci', () => {
  const source = BUNDLED_SOURCES.cci;
  const series: ReadonlyArray<{ readonly name: string; readonly bars: readonly Candle[] }> = [
    { name: 'syntheticBars', bars: syntheticBars(400, { spacingMs: 3_600_000 }) },
    { name: 'seededChannel', bars: seededChannelSeries(240, 0x55ee_66ff_7700_8811n) },
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly length: number;
    readonly src: SourceName;
    readonly pinetsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'defaults',
      length: 20,
      src: 'hlc3',
      pinetsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default inputs',
      length: 12,
      src: 'close',
      pinetsInputs: { length: 12, source: 'close' },
      adapterInputs: {
        length: { kind: 'int', value: 12 },
        source: { kind: 'source', value: 'close' },
      },
    },
  ];

  for (const dataset of series) {
    for (const testCase of cases) {
      it(`matches reference on ${dataset.name} with ${testCase.label}`, async () => {
        const ref = referenceCci(dataset.bars, testCase.length, testCase.src);
        const warmup = testCase.length - 1;

        const pineTs = await runOnPineTs(source, dataset.bars, testCase.pinetsInputs);
        assertMatches(
          pineTs.plots.get('CCI') ?? [],
          ref,
          warmup,
          `PineTS CCI (${dataset.name}, ${testCase.label})`,
        );

        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `cci-${dataset.name}-${testCase.length}`,
          dataset.bars,
          source,
          testCase.adapterInputs,
        );
        expect(adapter.error).toBeNull();
        expect(adapter.output.hlines.map((line) => line.value)).toEqual([100, 0, -100]);
        assertMatches(
          adapterPlot(adapter.output.plots, 'CCI'),
          ref,
          warmup,
          `adapter CCI (${dataset.name}, ${testCase.label})`,
        );
      });
    }
  }
});
