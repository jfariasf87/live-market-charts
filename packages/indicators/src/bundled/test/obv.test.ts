import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { findBundled } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

interface ObvReference {
  readonly obv: readonly number[];
  readonly signal: readonly (number | null)[];
}

function referenceObv(candles: readonly Candle[], signalLength: number): ObvReference {
  const n = candles.length;
  const obv: number[] = new Array(n).fill(0);
  for (let i = 1; i < n; i += 1) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const prevObv = obv[i - 1] ?? 0;
    if (cur === undefined || prev === undefined) continue;
    if (cur.close > prev.close) {
      obv[i] = prevObv + cur.volume;
    } else if (cur.close < prev.close) {
      obv[i] = prevObv - cur.volume;
    } else {
      obv[i] = prevObv;
    }
  }

  const signal: (number | null)[] = new Array(n).fill(null);
  const alpha = 2 / (signalLength + 1);
  let sum = 0;
  let prevEma: number | null = null;
  for (let i = 0; i < n; i += 1) {
    const v = obv[i] ?? 0;
    if (i < signalLength - 1) {
      sum += v;
      continue;
    }
    if (i === signalLength - 1) {
      prevEma = (sum + v) / signalLength;
    } else if (prevEma !== null) {
      prevEma = alpha * v + (1 - alpha) * prevEma;
    }
    signal[i] = prevEma;
  }

  return { obv, signal };
}

function seededMixedClosesSeries(count: number): Candle[] {
  const rng = new Lcg(0x6f62_7633n);
  const startMs = 1_708_000_000_000;
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let prevClose = 80;
  for (let i = 0; i < count; i += 1) {
    const open = prevClose;
    // Every 7th bar keeps the exact previous close to verify OBV holds flat.
    const close = i % 7 === 0 ? prevClose : Math.max(5, open * (1 + (rng.next() - 0.5) * 0.04));
    const high = Math.max(open, close) * (1 + rng.next() * 0.008);
    const low = Math.min(open, close) * (1 - rng.next() * 0.008);
    const volume = 50 + rng.next() * 1500;
    out.push({
      openTime: startMs + i * spacingMs,
      closeTime: startMs + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume,
    });
    prevClose = close;
  }
  return out;
}

function adapterPlotValues(values: Float64Array | undefined): (number | null)[] {
  expect(values).toBeDefined();
  if (values === undefined) return [];
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

describe('obv indicator', () => {
  const indicator = findBundled('obv');
  if (indicator === undefined) throw new Error('obv is not bundled');
  const source = indicator.source;

  const seriesList: ReadonlyArray<readonly [string, readonly Candle[]]> = [
    ['syntheticBars(400)', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededMixedClosesSeries(240)', seededMixedClosesSeries(240)],
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly signalLength: number;
    readonly pineTsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'default (signalLength=21)',
      signalLength: 21,
      pineTsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default (signalLength=9)',
      signalLength: 9,
      pineTsInputs: { signalLength: 9 },
      adapterInputs: { signalLength: { kind: 'int', value: 9 } },
    },
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const c of cases) {
      it(`matches reference on ${seriesName} with ${c.label}`, async () => {
        const ref = referenceObv(bars, c.signalLength);
        const signalWarmup = c.signalLength - 1;

        const pineTs = await runOnPineTs(source, bars, c.pineTsInputs);
        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `obv-${seriesName}-${c.signalLength}`,
          bars,
          source,
          c.adapterInputs,
        );
        expect(adapter.error).toBeNull();

        const tsObv = pineTs.plots.get('OBV');
        const tsSignal = pineTs.plots.get('Signal');
        expect(tsObv, 'PineTS plot OBV').toBeDefined();
        expect(tsSignal, 'PineTS plot Signal').toBeDefined();
        if (tsObv === undefined || tsSignal === undefined) return;

        const adapterObv = adapterPlotValues(
          adapter.output.plots.find((p) => p.title === 'OBV')?.values,
        );
        const adapterSignal = adapterPlotValues(
          adapter.output.plots.find((p) => p.title === 'Signal')?.values,
        );

        expect(tsObv.length).toBe(bars.length);
        expect(adapterObv.length).toBe(bars.length);
        expect(tsSignal.length).toBe(bars.length);
        expect(adapterSignal.length).toBe(bars.length);

        // OBV starts at 0 on bar 0 with no warm-up gap.
        expect(tsObv[0]).toBe(0);
        expect(adapterObv[0]).toBe(0);
        for (let i = 0; i < bars.length; i += 1) {
          expectNear(tsObv[i] ?? null, ref.obv[i] ?? null, `PineTS OBV bar ${i}`);
          expectNear(adapterObv[i] ?? null, ref.obv[i] ?? null, `adapter OBV bar ${i}`);
        }

        // Signal EMA warms up over signalLength - 1 bars.
        for (let i = 0; i < signalWarmup; i += 1) {
          expect(tsSignal[i], `PineTS Signal warm-up bar ${i}`).toBeNull();
          expect(adapterSignal[i], `adapter Signal warm-up bar ${i}`).toBeNull();
          expect(ref.signal[i], `ref Signal warm-up bar ${i}`).toBeNull();
        }
        for (let i = signalWarmup; i < bars.length; i += 1) {
          expect(ref.signal[i], `ref Signal bar ${i}`).not.toBeNull();
          expectNear(tsSignal[i] ?? null, ref.signal[i] ?? null, `PineTS Signal bar ${i}`);
          expectNear(adapterSignal[i] ?? null, ref.signal[i] ?? null, `adapter Signal bar ${i}`);
        }
      });
    }
  }
});
