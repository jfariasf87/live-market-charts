import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { candleAt, runScript } from './run.ts';

interface FractalsReference {
  /** Unshifted confirmation flags, at the confirming bar `bar_index >= 2 * periods`. */
  readonly upConfirmed: readonly number[];
  readonly downConfirmed: readonly number[];
  /** Shifted onto the fractal's own bar (`offset = -periods`). */
  readonly upOnFractalBar: readonly number[];
  readonly downOnFractalBar: readonly number[];
  readonly offset: number;
}

function williamsFractalsReference(candles: readonly Candle[], periods: number): FractalsReference {
  const n = candles.length;
  const upConfirmed = new Array<number>(n).fill(0);
  const downConfirmed = new Array<number>(n).fill(0);
  const upOnFractalBar = new Array<number>(n).fill(0);
  const downOnFractalBar = new Array<number>(n).fill(0);

  for (let i = 2 * periods; i < n; i += 1) {
    const pivotIdx = i - periods;
    const pivot = candles[pivotIdx];
    if (pivot === undefined) continue;
    let isUp = true;
    let isDown = true;
    for (let k = 1; k <= periods; k += 1) {
      const left = candles[pivotIdx - k];
      const right = candles[pivotIdx + k];
      if (left === undefined || right === undefined) continue;
      if (left.high >= pivot.high || right.high >= pivot.high) isUp = false;
      if (left.low <= pivot.low || right.low <= pivot.low) isDown = false;
    }
    if (isUp) {
      upConfirmed[i] = 1;
      upOnFractalBar[pivotIdx] = 1;
    }
    if (isDown) {
      downConfirmed[i] = 1;
      downOnFractalBar[pivotIdx] = 1;
    }
  }
  return {
    upConfirmed,
    downConfirmed,
    upOnFractalBar,
    downOnFractalBar,
    offset: -periods,
  };
}

function seededSwingsAndTiesBars(count: number): Candle[] {
  let state = 31415;
  const next = () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  const bars: Candle[] = [];
  let price = 150;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = Math.max(10, open + Math.sin(i * 0.45) * 3.0 + (next() - 0.5) * 2.0);
    let high = Math.max(open, close) + 0.3 + next() * 1.8;
    let low = Math.max(1, Math.min(open, close) - 0.3 - next() * 1.8);
    // Inject equal-high and equal-low double-top/bottom ties to test strict inequality.
    if (i === 40 || i === 41) high = 175.0;
    if (i === 80 || i === 81) low = 120.0;
    bars.push(candleAt(i, 3_600_000, open, high, low, close, 250 + next() * 750));
    price = close;
  }
  return bars;
}

describe('williams-fractals', () => {
  const source = BUNDLED_SOURCES['williams-fractals'];
  const seriesList: ReadonlyArray<readonly [string, Candle[]]> = [
    ['syntheticBars', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededSwingsAndTiesBars', seededSwingsAndTiesBars(250)],
  ];
  const paramSets: ReadonlyArray<readonly [string, number, boolean]> = [
    ['defaults', 2, true],
    ['non-default inputs', 4, false],
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const [caseName, periods, isDefault] of paramSets) {
      it(`matches reference on ${seriesName} (${caseName}) on PineTS and through the adapter`, async () => {
        const ref = williamsFractalsReference(bars, periods);
        const pineTsInputs: Record<string, unknown> = isDefault ? {} : { periods };
        const adapterInputs: InputValues = isDefault
          ? {}
          : { periods: { kind: 'int', value: periods } };

        // PineTS: keeps confirmation bar index unshifted and records offset in options.
        const tsRun = await runOnPineTs(source, bars, pineTsInputs);
        const rawPlots = tsRun.context.plots as Record<
          string,
          { readonly options?: { readonly offset?: unknown } }
        >;
        expect(rawPlots['Up fractal']?.options?.offset).toBe(ref.offset);
        expect(rawPlots['Down fractal']?.options?.offset).toBe(ref.offset);

        const tsUp = tsRun.plots.get('Up fractal') ?? [];
        const tsDown = tsRun.plots.get('Down fractal') ?? [];

        // Warm-up: bars before 2 * periods cannot confirm a fractal.
        for (let i = 0; i < 2 * periods; i += 1) {
          expect(tsUp[i], `ts up warmup ${i}`).toBe(0);
          expect(tsDown[i], `ts down warmup ${i}`).toBe(0);
        }
        // At least some fractals actually fire so the test is not comparing all zeros.
        expect(ref.upConfirmed.some((v) => v === 1)).toBe(true);
        expect(ref.downConfirmed.some((v) => v === 1)).toBe(true);

        for (let i = 0; i < bars.length; i += 1) {
          expectNear(tsUp[i] ?? null, ref.upConfirmed[i] ?? 0, `ts up[${i}]`);
          expectNear(tsDown[i] ?? null, ref.downConfirmed[i] ?? 0, `ts down[${i}]`);
        }

        // The adapter applies offset = -periods directly onto the fractal's own bar.
        const engine = createPineTsEngine();
        const adapterRun = await runScript(
          engine,
          `fractals-${seriesName}-${caseName}`,
          bars,
          source,
          adapterInputs,
        );
        expect(adapterRun.error).toBeNull();

        const upMarker = adapterRun.output.markers.find((m) => m.title === 'Up fractal');
        const downMarker = adapterRun.output.markers.find((m) => m.title === 'Down fractal');
        expect(upMarker?.location).toBe('above_bar');
        expect(downMarker?.location).toBe('below_bar');

        const wUp = Array.from(upMarker?.values ?? new Uint8Array());
        const wDown = Array.from(downMarker?.values ?? new Uint8Array());
        // First `periods` bars and last `periods` bars can never hold a confirmed fractal.
        for (let i = 0; i < periods; i += 1) {
          expect(wUp[i], `adapter up leading ${i}`).toBe(0);
          expect(wDown[i], `adapter down leading ${i}`).toBe(0);
          expect(wUp[bars.length - 1 - i], `adapter up trailing ${i}`).toBe(0);
          expect(wDown[bars.length - 1 - i], `adapter down trailing ${i}`).toBe(0);
        }
        for (let i = 0; i < bars.length; i += 1) {
          expectNear(wUp[i] ?? 0, ref.upOnFractalBar[i] ?? 0, `adapter up[${i}]`);
          expectNear(wDown[i] ?? 0, ref.downOnFractalBar[i] ?? 0, `adapter down[${i}]`);
        }
      }, 30_000);
    }
  }
});
