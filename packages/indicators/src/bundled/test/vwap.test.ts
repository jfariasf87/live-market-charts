import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { candleAt, runScript } from './run.ts';

type SourceName = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'hlcc4' | 'ohlc4';

interface VwapParams {
  readonly source: SourceName;
  readonly mult: number;
}

interface VwapReference {
  readonly vwap: readonly (number | null)[];
  readonly upper: readonly (number | null)[];
  readonly lower: readonly (number | null)[];
}

function pickSource(bar: Candle, name: SourceName): number {
  switch (name) {
    case 'open':
      return bar.open;
    case 'high':
      return bar.high;
    case 'low':
      return bar.low;
    case 'close':
      return bar.close;
    case 'hl2':
      return (bar.high + bar.low) / 2;
    case 'hlc3':
      return (bar.high + bar.low + bar.close) / 3;
    case 'hlcc4':
      return (bar.high + bar.low + bar.close + bar.close) / 4;
    case 'ohlc4':
      return (bar.open + bar.high + bar.low + bar.close) / 4;
  }
}

function vwapReference(candles: readonly Candle[], params: VwapParams): VwapReference {
  const vwap: (number | null)[] = [];
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];

  let currentDay = Number.NaN;
  let dayPrices: number[] = [];
  let dayVolumes: number[] = [];

  for (let i = 0; i < candles.length; i += 1) {
    const bar = candles[i];
    if (bar === undefined) continue;
    const day = Math.floor(bar.openTime / 86_400_000);
    if (i === 0 || day !== currentDay) {
      currentDay = day;
      dayPrices = [];
      dayVolumes = [];
    }
    if (bar.volume > 0) {
      dayPrices.push(pickSource(bar, params.source));
      dayVolumes.push(bar.volume);
    }

    let sumVol = 0;
    let sumPV = 0;
    for (let k = 0; k < dayPrices.length; k += 1) {
      const p = dayPrices[k] ?? 0;
      const v = dayVolumes[k] ?? 0;
      sumVol += v;
      sumPV += p * v;
    }

    if (sumVol <= 0) {
      vwap.push(null);
      upper.push(null);
      lower.push(null);
      continue;
    }

    const mean = sumPV / sumVol;
    let weightedSqDiff = 0;
    for (let k = 0; k < dayPrices.length; k += 1) {
      const p = dayPrices[k] ?? 0;
      const v = dayVolumes[k] ?? 0;
      const diff = p - mean;
      weightedSqDiff += v * diff * diff;
    }
    const stdev = Math.sqrt(Math.max(0, weightedSqDiff / sumVol));
    vwap.push(mean);
    upper.push(mean + params.mult * stdev);
    lower.push(mean - params.mult * stdev);
  }
  return { vwap, upper, lower };
}

function seededMultiDayWithZeroVolumeBars(count: number): Candle[] {
  let state = 7777;
  const next = () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  const bars: Candle[] = [];
  let price = 85;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = Math.max(5, open + Math.sin(i * 0.25) * 1.4 + (next() - 0.5) * 2.2);
    const high = Math.max(open, close) + 0.15 + next() * 0.9;
    const low = Math.max(1, Math.min(open, close) - 0.15 - next() * 0.9);
    // Start day 0 with two zero-volume bars (warm-up) and include mid-day zero-volume bars.
    const hourOfDay = i % 24;
    const zeroVol = i < 2 || (hourOfDay === 0 && i === 48) || hourOfDay === 7 || hourOfDay === 15;
    const volume = zeroVol ? 0 : 150 + next() * 900;
    bars.push(candleAt(i, 3_600_000, open, high, low, close, volume));
    price = close;
  }
  return bars;
}

function adapterValues(values: Float64Array): (number | null)[] {
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

describe('vwap', () => {
  const source = BUNDLED_SOURCES.vwap;
  const seriesList: ReadonlyArray<readonly [string, Candle[]]> = [
    ['syntheticBars', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededMultiDayWithZeroVolumeBars', seededMultiDayWithZeroVolumeBars(168)],
  ];
  const paramSets: ReadonlyArray<readonly [string, VwapParams, boolean]> = [
    ['defaults', { source: 'hlc3', mult: 1 }, true],
    ['non-default inputs', { source: 'close', mult: 2.2 }, false],
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const [caseName, params, isDefault] of paramSets) {
      it(`matches reference on ${seriesName} (${caseName}) on PineTS and through the adapter`, async () => {
        const ref = vwapReference(bars, params);
        const pineTsInputs: Record<string, unknown> = isDefault ? {} : { ...params };
        const adapterInputs: InputValues = isDefault
          ? {}
          : {
              source: { kind: 'source', value: params.source },
              mult: { kind: 'float', value: params.mult },
            };

        const tsRun = await runOnPineTs(source, bars, pineTsInputs);
        const tsVwap = tsRun.plots.get('VWAP') ?? [];
        const tsUpper = tsRun.plots.get('Upper band') ?? [];
        const tsLower = tsRun.plots.get('Lower band') ?? [];

        const firstVolumeIdx = bars.findIndex((b) => b.volume > 0);
        for (let i = 0; i < firstVolumeIdx; i += 1) {
          expect(tsVwap[i], `ts vwap warmup ${i}`).toBeNull();
          expect(tsUpper[i], `ts upper warmup ${i}`).toBeNull();
          expect(tsLower[i], `ts lower warmup ${i}`).toBeNull();
        }
        for (let i = 0; i < bars.length; i += 1) {
          expectNear(tsVwap[i] ?? null, ref.vwap[i] ?? null, `ts vwap[${i}]`);
          expectNear(tsUpper[i] ?? null, ref.upper[i] ?? null, `ts upper[${i}]`);
          expectNear(tsLower[i] ?? null, ref.lower[i] ?? null, `ts lower[${i}]`);
        }

        const engine = createPineTsEngine();
        const adapterRun = await runScript(
          engine,
          `vwap-${seriesName}-${caseName}`,
          bars,
          source,
          adapterInputs,
        );
        expect(adapterRun.error).toBeNull();

        const getAdapter = (title: string) => {
          const plot = adapterRun.output.plots.find((p) => p.title === title);
          expect(plot, `adapter plot ${title}`).toBeDefined();
          return adapterValues(plot?.values ?? new Float64Array());
        };
        const wVwap = getAdapter('VWAP');
        const wUpper = getAdapter('Upper band');
        const wLower = getAdapter('Lower band');

        for (let i = 0; i < firstVolumeIdx; i += 1) {
          expect(wVwap[i], `adapter vwap warmup ${i}`).toBeNull();
          expect(wUpper[i], `adapter upper warmup ${i}`).toBeNull();
          expect(wLower[i], `adapter lower warmup ${i}`).toBeNull();
        }
        for (let i = 0; i < bars.length; i += 1) {
          expectNear(wVwap[i] ?? null, ref.vwap[i] ?? null, `adapter vwap[${i}]`);
          expectNear(wUpper[i] ?? null, ref.upper[i] ?? null, `adapter upper[${i}]`);
          expectNear(wLower[i] ?? null, ref.lower[i] ?? null, `adapter lower[${i}]`);
        }
      }, 30_000);
    }
  }
});
