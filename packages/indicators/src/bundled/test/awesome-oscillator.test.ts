import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { CORPUS_START_MS, Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

function referenceSma(values: readonly number[], length: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let t = 0; t < values.length; t += 1) {
    if (t < length - 1) {
      out.push(null);
      continue;
    }
    let sum = 0;
    for (let j = 0; j < length; j += 1) {
      sum += values[t - j] ?? 0;
    }
    out.push(sum / length);
  }
  return out;
}

function referenceAwesomeOscillator(
  candles: readonly Candle[],
  fastLength: number,
  slowLength: number,
): (number | null)[] {
  const hl2 = candles.map((candle) => (candle.high + candle.low) / 2);
  const fast = referenceSma(hl2, fastLength);
  const slow = referenceSma(hl2, slowLength);
  return hl2.map((_, t) => {
    const f = fast[t] ?? null;
    const s = slow[t] ?? null;
    return f === null || s === null ? null : f - s;
  });
}

function seededMidpointSeries(count: number, seed: bigint): Candle[] {
  const rng = new Lcg(seed);
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let price = 45;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = Math.max(open + Math.sin(i * 0.13) * 2.4 + (rng.next() - 0.5) * 3.5, 2);
    const high = Math.max(open, close) + rng.next() * 1.8;
    const low = Math.max(Math.min(open, close) - rng.next() * 1.8, 0.5);
    out.push({
      openTime: CORPUS_START_MS + i * spacingMs,
      closeTime: CORPUS_START_MS + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume: 100 + rng.next() * 500,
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

describe('awesome-oscillator', () => {
  const source = BUNDLED_SOURCES['awesome-oscillator'];
  const series: ReadonlyArray<{ readonly name: string; readonly bars: readonly Candle[] }> = [
    { name: 'syntheticBars', bars: syntheticBars(400, { spacingMs: 3_600_000 }) },
    { name: 'seededMidpoint', bars: seededMidpointSeries(240, 0x7700_8811_9922_aa33n) },
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly fastLength: number;
    readonly slowLength: number;
    readonly pinetsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'defaults',
      fastLength: 5,
      slowLength: 34,
      pinetsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default inputs',
      fastLength: 3,
      slowLength: 15,
      pinetsInputs: { fastLength: 3, slowLength: 15 },
      adapterInputs: {
        fastLength: { kind: 'int', value: 3 },
        slowLength: { kind: 'int', value: 15 },
      },
    },
  ];

  for (const dataset of series) {
    for (const testCase of cases) {
      it(`matches reference on ${dataset.name} with ${testCase.label}`, async () => {
        const ref = referenceAwesomeOscillator(
          dataset.bars,
          testCase.fastLength,
          testCase.slowLength,
        );
        const warmup = Math.max(testCase.fastLength, testCase.slowLength) - 1;

        const pineTs = await runOnPineTs(source, dataset.bars, testCase.pinetsInputs);
        assertMatches(
          pineTs.plots.get('AO') ?? [],
          ref,
          warmup,
          `PineTS AO (${dataset.name}, ${testCase.label})`,
        );

        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `ao-${dataset.name}-${testCase.fastLength}`,
          dataset.bars,
          source,
          testCase.adapterInputs,
        );
        expect(adapter.error).toBeNull();
        expect(adapter.output.hlines.map((line) => line.value)).toEqual([0]);
        assertMatches(
          adapterPlot(adapter.output.plots, 'AO'),
          ref,
          warmup,
          `adapter AO (${dataset.name}, ${testCase.label})`,
        );

        // Rising bars (ao > ao[1]) and non-rising bars get distinct column colours.
        const aoPlot = adapter.output.plots.find((plot) => plot.title === 'AO');
        expect(aoPlot).toBeDefined();
        let risingColor: number | null = null;
        let fallingColor: number | null = null;
        for (let i = warmup + 1; i < ref.length; i += 1) {
          const curr = ref[i];
          const prev = ref[i - 1];
          const color = aoPlot?.colors[i];
          if (curr === null || curr === undefined || prev === null || prev === undefined) continue;
          if (color === undefined || color === 0) continue;
          if (curr > prev) {
            if (risingColor === null) risingColor = color;
            expect(color, `rising color bar ${i}`).toBe(risingColor);
          } else {
            if (fallingColor === null) fallingColor = color;
            expect(color, `falling color bar ${i}`).toBe(fallingColor);
          }
        }
        expect(risingColor).not.toBeNull();
        expect(fallingColor).not.toBeNull();
        expect(risingColor).not.toBe(fallingColor);
      });
    }
  }
});
