import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { candleAt, runScript } from './run.ts';

interface SarParams {
  readonly start: number;
  readonly increment: number;
  readonly maximum: number;
}

function parabolicSarReference(candles: readonly Candle[], params: SarParams): (number | null)[] {
  const out: (number | null)[] = [];
  let rising = true;
  let sar = Number.NaN;
  let ep = Number.NaN;
  let af = params.start;

  for (let i = 0; i < candles.length; i += 1) {
    const bar = candles[i];
    if (bar === undefined) continue;
    if (i === 0) {
      out.push(null);
      continue;
    }
    const prev1 = candles[i - 1];
    if (prev1 === undefined) continue;

    if (i === 1) {
      rising = bar.close >= prev1.close;
      sar = rising ? Math.min(bar.low, prev1.low) : Math.max(bar.high, prev1.high);
      ep = rising ? Math.max(bar.high, prev1.high) : Math.min(bar.low, prev1.low);
      af = params.start;
      out.push(sar);
      continue;
    }

    const prev2 = candles[i - 2];
    if (prev2 === undefined) continue;

    let candidate = sar + af * (ep - sar);
    if (rising) {
      candidate = Math.min(candidate, Math.min(prev1.low, prev2.low));
      if (bar.low < candidate) {
        rising = false;
        sar = Math.max(ep, bar.high);
        ep = bar.low;
        af = params.start;
      } else {
        sar = candidate;
        if (bar.high > ep) {
          ep = bar.high;
          af = Math.min(af + params.increment, params.maximum);
        }
      }
    } else {
      candidate = Math.max(candidate, Math.max(prev1.high, prev2.high));
      if (bar.high > candidate) {
        rising = true;
        sar = Math.min(ep, bar.low);
        ep = bar.high;
        af = params.start;
      } else {
        sar = candidate;
        if (bar.low < ep) {
          ep = bar.low;
          af = Math.min(af + params.increment, params.maximum);
        }
      }
    }
    out.push(sar);
  }
  return out;
}

function seededTrendReversalBars(count: number): Candle[] {
  let state = 4242;
  const next = () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  const bars: Candle[] = [];
  let price = 180;
  for (let i = 0; i < count; i += 1) {
    // Alternate multi-bar rallies and selloffs so SAR flips repeatedly and clamps against swings.
    const leg = Math.floor(i / 18) % 2 === 0 ? 1 : -1;
    const open = price;
    const close = Math.max(10, open + leg * (0.6 + next() * 2.2) + (next() - 0.5) * 1.4);
    const high = Math.max(open, close) + 0.3 + next() * 1.6;
    const low = Math.max(1, Math.min(open, close) - 0.3 - next() * 1.6);
    bars.push(candleAt(i, 3_600_000, open, high, low, close, 500 + next() * 500));
    price = close;
  }
  return bars;
}

function adapterValues(values: Float64Array): (number | null)[] {
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

describe('parabolic-sar', () => {
  const source = BUNDLED_SOURCES['parabolic-sar'];
  const seriesList: ReadonlyArray<readonly [string, Candle[]]> = [
    ['syntheticBars', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededTrendReversalBars', seededTrendReversalBars(300)],
  ];
  const paramSets: ReadonlyArray<readonly [string, SarParams, boolean]> = [
    ['defaults', { start: 0.02, increment: 0.02, maximum: 0.2 }, true],
    ['non-default inputs', { start: 0.015, increment: 0.03, maximum: 0.25 }, false],
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const [caseName, params, isDefault] of paramSets) {
      it(`matches reference on ${seriesName} (${caseName}) on PineTS and through the adapter`, async () => {
        const ref = parabolicSarReference(bars, params);
        const pineTsInputs: Record<string, unknown> = isDefault ? {} : { ...params };
        const adapterInputs: InputValues = isDefault
          ? {}
          : {
              start: { kind: 'float', value: params.start },
              increment: { kind: 'float', value: params.increment },
              maximum: { kind: 'float', value: params.maximum },
            };

        const tsRun = await runOnPineTs(source, bars, pineTsInputs);
        const tsSar = tsRun.plots.get('SAR') ?? [];
        expect(tsSar).toHaveLength(bars.length);
        // Warm-up: bar 0 has no SAR value.
        expect(tsSar[0]).toBeNull();
        expect(tsSar[1]).not.toBeNull();

        for (let i = 0; i < bars.length; i += 1) {
          expectNear(tsSar[i] ?? null, ref[i] ?? null, `ts SAR[${i}]`);
        }

        const engine = createPineTsEngine();
        const adapterRun = await runScript(
          engine,
          `psar-${seriesName}-${caseName}`,
          bars,
          source,
          adapterInputs,
        );
        expect(adapterRun.error).toBeNull();
        const sarPlot = adapterRun.output.plots.find((p) => p.title === 'SAR');
        expect(sarPlot).toBeDefined();
        expect(sarPlot?.style).toBe('circles');

        const wSar = adapterValues(sarPlot?.values ?? new Float64Array());
        expect(wSar[0]).toBeNull();
        expect(wSar[1]).not.toBeNull();
        for (let i = 0; i < bars.length; i += 1) {
          expectNear(wSar[i] ?? null, ref[i] ?? null, `adapter SAR[${i}]`);
        }
      }, 30_000);
    }
  }
});
