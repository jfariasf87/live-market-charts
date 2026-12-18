import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { candleAt, runScript } from './run.ts';

interface DonchianReference {
  readonly upper: readonly (number | null)[];
  readonly lower: readonly (number | null)[];
  readonly basis: readonly (number | null)[];
}

function donchianReference(candles: readonly Candle[], length: number): DonchianReference {
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  const basis: (number | null)[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    if (i < length - 1) {
      upper.push(null);
      lower.push(null);
      basis.push(null);
      continue;
    }
    let highest = Number.NEGATIVE_INFINITY;
    let lowest = Number.POSITIVE_INFINITY;
    for (let j = i - length + 1; j <= i; j += 1) {
      const bar = candles[j];
      if (bar === undefined) continue;
      if (bar.high > highest) highest = bar.high;
      if (bar.low < lowest) lowest = bar.low;
    }
    upper.push(highest);
    lower.push(lowest);
    basis.push((highest + lowest) / 2);
  }
  return { upper, lower, basis };
}

function seededRangeBars(count: number): Candle[] {
  let state = 9001;
  const next = () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  const bars: Candle[] = [];
  let price = 60;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = Math.max(5, open + Math.cos(i * 0.11) * 1.8 + (next() - 0.5) * 2.4);
    const high = Math.max(open, close) + 0.2 + next() * 1.4;
    const low = Math.max(0.5, Math.min(open, close) - 0.2 - next() * 1.4);
    bars.push(candleAt(i, 3_600_000, open, high, low, close, 300 + next() * 700));
    price = close;
  }
  return bars;
}

function adapterValues(values: Float64Array): (number | null)[] {
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

describe('donchian-channels', () => {
  const source = BUNDLED_SOURCES['donchian-channels'];
  const seriesList: ReadonlyArray<readonly [string, Candle[]]> = [
    ['syntheticBars', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededRangeBars', seededRangeBars(280)],
  ];
  const paramSets: ReadonlyArray<readonly [string, number, boolean]> = [
    ['defaults', 20, true],
    ['non-default inputs', 13, false],
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const [caseName, length, isDefault] of paramSets) {
      it(`matches reference on ${seriesName} (${caseName}) on PineTS and through the adapter`, async () => {
        const ref = donchianReference(bars, length);
        const pineTsInputs: Record<string, unknown> = isDefault ? {} : { length };
        const adapterInputs: InputValues = isDefault
          ? {}
          : { length: { kind: 'int', value: length } };

        const tsRun = await runOnPineTs(source, bars, pineTsInputs);
        const tsUpper = tsRun.plots.get('Upper') ?? [];
        const tsBasis = tsRun.plots.get('Basis') ?? [];
        const tsLower = tsRun.plots.get('Lower') ?? [];

        // Warm-up: bars before length - 1 have no values.
        for (let i = 0; i < length - 1; i += 1) {
          expect(tsUpper[i], `ts upper warmup ${i}`).toBeNull();
          expect(tsBasis[i], `ts basis warmup ${i}`).toBeNull();
          expect(tsLower[i], `ts lower warmup ${i}`).toBeNull();
        }
        for (let i = 0; i < bars.length; i += 1) {
          expectNear(tsUpper[i] ?? null, ref.upper[i] ?? null, `ts upper[${i}]`);
          expectNear(tsBasis[i] ?? null, ref.basis[i] ?? null, `ts basis[${i}]`);
          expectNear(tsLower[i] ?? null, ref.lower[i] ?? null, `ts lower[${i}]`);
        }

        const engine = createPineTsEngine();
        const adapterRun = await runScript(
          engine,
          `donchian-${seriesName}-${caseName}`,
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
        const wUpper = getAdapter('Upper');
        const wBasis = getAdapter('Basis');
        const wLower = getAdapter('Lower');

        for (let i = 0; i < length - 1; i += 1) {
          expect(wUpper[i], `adapter upper warmup ${i}`).toBeNull();
          expect(wBasis[i], `adapter basis warmup ${i}`).toBeNull();
          expect(wLower[i], `adapter lower warmup ${i}`).toBeNull();
        }
        for (let i = 0; i < bars.length; i += 1) {
          expectNear(wUpper[i] ?? null, ref.upper[i] ?? null, `adapter upper[${i}]`);
          expectNear(wBasis[i] ?? null, ref.basis[i] ?? null, `adapter basis[${i}]`);
          expectNear(wLower[i] ?? null, ref.lower[i] ?? null, `adapter lower[${i}]`);
        }
      }, 30_000);
    }
  }
});
