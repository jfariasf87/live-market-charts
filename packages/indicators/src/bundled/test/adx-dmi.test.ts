import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { findBundled } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

function rma(values: readonly (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  let count = 0;
  let prev: number | null = null;
  const alpha = 1 / length;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v === undefined || v === null) continue;
    if (prev === null) {
      sum += v;
      count += 1;
      if (count === length) {
        prev = sum / length;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

interface AdxDmiReference {
  readonly plusDI: readonly (number | null)[];
  readonly minusDI: readonly (number | null)[];
  readonly adx: readonly (number | null)[];
}

function referenceAdxDmi(
  candles: readonly Candle[],
  diLength: number,
  adxSmoothing: number,
): AdxDmiReference {
  const n = candles.length;
  const plusDM: (number | null)[] = new Array(n).fill(null);
  const minusDM: (number | null)[] = new Array(n).fill(null);
  const tr: (number | null)[] = new Array(n).fill(null);

  for (let i = 1; i < n; i += 1) {
    const cur = candles[i];
    const prev = candles[i - 1];
    if (cur === undefined || prev === undefined) continue;
    const up = cur.high - prev.high;
    const down = prev.low - cur.low;
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
    tr[i] = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close),
    );
  }

  const smoothedTR = rma(tr, diLength);
  const smoothedPlus = rma(plusDM, diLength);
  const smoothedMinus = rma(minusDM, diLength);

  const plusDI: (number | null)[] = new Array(n).fill(null);
  const minusDI: (number | null)[] = new Array(n).fill(null);
  const dx: (number | null)[] = new Array(n).fill(null);

  for (let i = 0; i < n; i += 1) {
    const str = smoothedTR[i];
    const sp = smoothedPlus[i];
    const sm = smoothedMinus[i];
    if (
      str === undefined ||
      str === null ||
      sp === undefined ||
      sp === null ||
      sm === undefined ||
      sm === null
    ) {
      continue;
    }
    const pdi = str === 0 ? 0 : (100 * sp) / str;
    const mdi = str === 0 ? 0 : (100 * sm) / str;
    plusDI[i] = pdi;
    minusDI[i] = mdi;
    const sum = pdi + mdi;
    dx[i] = sum === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / sum;
  }

  return { plusDI, minusDI, adx: rma(dx, adxSmoothing) };
}

function seededTrendingSeries(count: number): Candle[] {
  const rng = new Lcg(0x6164_7831n);
  const startMs = 1_705_000_000_000;
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let price = 250;
  for (let i = 0; i < count; i += 1) {
    const regime = Math.floor(i / 45) % 3;
    const drift = regime === 0 ? 0.004 : regime === 1 ? -0.0035 : 0.0;
    const open = price;
    const close = Math.max(5, open * (1 + drift + (rng.next() - 0.5) * 0.025));
    const high = Math.max(open, close) * (1 + rng.next() * 0.008);
    const low = Math.min(open, close) * (1 - rng.next() * 0.008);
    const volume = 200 + rng.next() * 1200;
    out.push({
      openTime: startMs + i * spacingMs,
      closeTime: startMs + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume,
    });
    price = close;
  }
  return out;
}

function adapterPlotValues(values: Float64Array | undefined): (number | null)[] {
  expect(values).toBeDefined();
  if (values === undefined) return [];
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

describe('adx-dmi indicator', () => {
  const indicator = findBundled('adx-dmi');
  if (indicator === undefined) throw new Error('adx-dmi is not bundled');
  const source = indicator.source;

  const seriesList: ReadonlyArray<readonly [string, readonly Candle[]]> = [
    ['syntheticBars(400)', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededTrendingSeries(260)', seededTrendingSeries(260)],
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly diLength: number;
    readonly adxSmoothing: number;
    readonly threshold: number;
    readonly pineTsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'defaults (14, 14, 25)',
      diLength: 14,
      adxSmoothing: 14,
      threshold: 25,
      pineTsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default (9, 7, 30)',
      diLength: 9,
      adxSmoothing: 7,
      threshold: 30,
      pineTsInputs: { diLength: 9, adxSmoothing: 7, threshold: 30 },
      adapterInputs: {
        diLength: { kind: 'int', value: 9 },
        adxSmoothing: { kind: 'int', value: 7 },
        threshold: { kind: 'int', value: 30 },
      },
    },
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const c of cases) {
      it(`matches reference on ${seriesName} with ${c.label}`, async () => {
        const ref = referenceAdxDmi(bars, c.diLength, c.adxSmoothing);
        const diWarmup = c.diLength;
        const adxWarmup = c.diLength + c.adxSmoothing - 1;

        const pineTs = await runOnPineTs(source, bars, c.pineTsInputs);
        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `adx-${seriesName}-${c.diLength}-${c.adxSmoothing}`,
          bars,
          source,
          c.adapterInputs,
        );
        expect(adapter.error).toBeNull();

        const pairs: ReadonlyArray<readonly [string, readonly (number | null)[], number]> = [
          ['+DI', ref.plusDI, diWarmup],
          ['-DI', ref.minusDI, diWarmup],
          ['ADX', ref.adx, adxWarmup],
        ];

        for (const [title, expected, warmup] of pairs) {
          const tsSeries = pineTs.plots.get(title);
          expect(tsSeries, `PineTS plot ${title}`).toBeDefined();
          if (tsSeries === undefined) continue;
          const adapterSeries = adapterPlotValues(
            adapter.output.plots.find((p) => p.title === title)?.values,
          );

          expect(tsSeries.length).toBe(bars.length);
          expect(adapterSeries.length).toBe(bars.length);

          for (let i = 0; i < warmup; i += 1) {
            expect(tsSeries[i], `PineTS ${title} warm-up bar ${i}`).toBeNull();
            expect(adapterSeries[i], `adapter ${title} warm-up bar ${i}`).toBeNull();
            expect(expected[i], `ref ${title} warm-up bar ${i}`).toBeNull();
          }

          for (let i = warmup; i < bars.length; i += 1) {
            expect(expected[i], `ref ${title} bar ${i}`).not.toBeNull();
            expectNear(tsSeries[i] ?? null, expected[i] ?? null, `PineTS ${title} bar ${i}`);
            expectNear(adapterSeries[i] ?? null, expected[i] ?? null, `adapter ${title} bar ${i}`);
          }
        }

        const tsThreshold = pineTs.plots.get('Threshold');
        expect(tsThreshold?.at(-1)).toBe(c.threshold);
        expect(adapter.output.hlines.find((h) => h.title === 'Threshold')?.value).toBe(c.threshold);
      });
    }
  }
});
