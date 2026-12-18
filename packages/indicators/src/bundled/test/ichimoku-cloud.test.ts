import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { candleAt, runScript } from './run.ts';

interface IchimokuParams {
  readonly conversionLength: number;
  readonly baseLength: number;
  readonly spanBLength: number;
  readonly displacement: number;
}

interface IchimokuReference {
  readonly conversion: readonly (number | null)[];
  readonly base: readonly (number | null)[];
  readonly spanA: readonly (number | null)[];
  readonly spanB: readonly (number | null)[];
  readonly offset: number;
}

function midpointSeries(candles: readonly Candle[], length: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    if (i < length - 1) {
      out.push(null);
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
    out.push((highest + lowest) / 2);
  }
  return out;
}

function ichimokuReference(candles: readonly Candle[], params: IchimokuParams): IchimokuReference {
  const conversion = midpointSeries(candles, params.conversionLength);
  const base = midpointSeries(candles, params.baseLength);
  const spanB = midpointSeries(candles, params.spanBLength);
  const spanA: (number | null)[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const c = conversion[i];
    const b = base[i];
    spanA.push(c === null || c === undefined || b === null || b === undefined ? null : (c + b) / 2);
  }
  return {
    conversion,
    base,
    spanA,
    spanB,
    offset: params.displacement - 1,
  };
}

function seededWaveBars(count: number): Candle[] {
  let state = 1337;
  const next = () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  const bars: Candle[] = [];
  let price = 250;
  for (let i = 0; i < count; i += 1) {
    const drift = Math.sin(i * 0.09) * 3.5 + (next() - 0.5) * 4;
    const open = price;
    const close = Math.max(10, open + drift);
    const high = Math.max(open, close) + 0.5 + next() * 2.5;
    const low = Math.max(1, Math.min(open, close) - 0.5 - next() * 2.5);
    const volume = 200 + next() * 800;
    bars.push(candleAt(i, 3_600_000, open, high, low, close, volume));
    price = close;
  }
  return bars;
}

function adapterValues(values: Float64Array): (number | null)[] {
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

describe('ichimoku-cloud', () => {
  const source = BUNDLED_SOURCES['ichimoku-cloud'];
  const seriesList: ReadonlyArray<readonly [string, Candle[]]> = [
    ['syntheticBars', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededWaveBars', seededWaveBars(300)],
  ];
  const paramSets: ReadonlyArray<readonly [string, IchimokuParams, boolean]> = [
    ['defaults', { conversionLength: 9, baseLength: 26, spanBLength: 52, displacement: 26 }, true],
    [
      'non-default inputs',
      { conversionLength: 7, baseLength: 18, spanBLength: 35, displacement: 15 },
      false,
    ],
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const [caseName, params, isDefault] of paramSets) {
      it(`matches reference on ${seriesName} (${caseName}) on PineTS and through the adapter`, async () => {
        const ref = ichimokuReference(bars, params);
        const pineTsInputs: Record<string, unknown> = isDefault ? {} : { ...params };
        const adapterInputs: InputValues = isDefault
          ? {}
          : {
              conversionLength: { kind: 'int', value: params.conversionLength },
              baseLength: { kind: 'int', value: params.baseLength },
              spanBLength: { kind: 'int', value: params.spanBLength },
              displacement: { kind: 'int', value: params.displacement },
            };

        // PineTS: keeps spans unshifted and exposes offset in plot options.
        const tsRun = await runOnPineTs(source, bars, pineTsInputs);
        const rawPlots = tsRun.context.plots as Record<
          string,
          { readonly options?: { readonly offset?: unknown } }
        >;
        expect(rawPlots['Leading span A']?.options?.offset).toBe(ref.offset);
        expect(rawPlots['Leading span B']?.options?.offset).toBe(ref.offset);

        const tsConversion = tsRun.plots.get('Conversion line') ?? [];
        const tsBase = tsRun.plots.get('Base line') ?? [];
        const tsSpanA = tsRun.plots.get('Leading span A') ?? [];
        const tsSpanB = tsRun.plots.get('Leading span B') ?? [];

        expect(tsConversion).toHaveLength(bars.length);
        expect(tsBase).toHaveLength(bars.length);
        expect(tsSpanA).toHaveLength(bars.length);
        expect(tsSpanB).toHaveLength(bars.length);

        // Warm-up: bars before each line's first value have none.
        for (let i = 0; i < params.conversionLength - 1; i += 1) {
          expect(tsConversion[i], `ts conversion warmup ${i}`).toBeNull();
        }
        for (let i = 0; i < params.baseLength - 1; i += 1) {
          expect(tsBase[i], `ts base warmup ${i}`).toBeNull();
        }
        const spanAWarmup = Math.max(params.conversionLength, params.baseLength) - 1;
        for (let i = 0; i < spanAWarmup; i += 1) {
          expect(tsSpanA[i], `ts spanA warmup ${i}`).toBeNull();
        }
        for (let i = 0; i < params.spanBLength - 1; i += 1) {
          expect(tsSpanB[i], `ts spanB warmup ${i}`).toBeNull();
        }

        for (let i = 0; i < bars.length; i += 1) {
          expectNear(tsConversion[i] ?? null, ref.conversion[i] ?? null, `ts conversion[${i}]`);
          expectNear(tsBase[i] ?? null, ref.base[i] ?? null, `ts base[${i}]`);
          expectNear(tsSpanA[i] ?? null, ref.spanA[i] ?? null, `ts spanA[${i}]`);
          expectNear(tsSpanB[i] ?? null, ref.spanB[i] ?? null, `ts spanB[${i}]`);
        }

        // The adapter applies a positive offset directly to plot values.
        const engine = createPineTsEngine();
        const adapterRun = await runScript(
          engine,
          `ichimoku-${seriesName}-${caseName}`,
          bars,
          source,
          adapterInputs,
        );
        expect(adapterRun.error).toBeNull();

        const getAdapter = (title: string) => {
          const found = adapterRun.output.plots.find((p) => p.title === title);
          expect(found, `adapter plot ${title}`).toBeDefined();
          return adapterValues(found?.values ?? new Float64Array());
        };
        const wConversion = getAdapter('Conversion line');
        const wBase = getAdapter('Base line');
        const wSpanA = getAdapter('Leading span A');
        const wSpanB = getAdapter('Leading span B');

        for (let i = 0; i < bars.length; i += 1) {
          expectNear(wConversion[i] ?? null, ref.conversion[i] ?? null, `adapter conversion[${i}]`);
          expectNear(wBase[i] ?? null, ref.base[i] ?? null, `adapter base[${i}]`);
        }
        for (let i = 0; i < ref.offset; i += 1) {
          expect(wSpanA[i], `adapter spanA shift blank ${i}`).toBeNull();
          expect(wSpanB[i], `adapter spanB shift blank ${i}`).toBeNull();
        }
        for (let i = 0; i + ref.offset < bars.length; i += 1) {
          expectNear(
            wSpanA[i + ref.offset] ?? null,
            ref.spanA[i] ?? null,
            `adapter spanA[${i + ref.offset}]`,
          );
          expectNear(
            wSpanB[i + ref.offset] ?? null,
            ref.spanB[i] ?? null,
            `adapter spanB[${i + ref.offset}]`,
          );
        }
      }, 30_000);
    }
  }
});
