import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { findBundled } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

function referenceMfi(candles: readonly Candle[], length: number): (number | null)[] {
  const n = candles.length;
  const tp: number[] = new Array(n).fill(0);
  const posFlow: (number | null)[] = new Array(n).fill(null);
  const negFlow: (number | null)[] = new Array(n).fill(null);

  for (let i = 0; i < n; i += 1) {
    const cur = candles[i];
    if (cur === undefined) continue;
    const typical = (cur.high + cur.low + cur.close) / 3;
    tp[i] = typical;
    if (i === 0) continue;
    const prevTypical = tp[i - 1] ?? typical;
    const raw = typical * cur.volume;
    posFlow[i] = typical > prevTypical ? raw : 0;
    negFlow[i] = typical < prevTypical ? raw : 0;
  }

  const out: (number | null)[] = new Array(n).fill(null);
  for (let i = length; i < n; i += 1) {
    let rising = 0;
    let falling = 0;
    for (let k = i - length + 1; k <= i; k += 1) {
      rising += posFlow[k] ?? 0;
      falling += negFlow[k] ?? 0;
    }
    out[i] = falling === 0 ? 100 : 100 - 100 / (1 + rising / falling);
  }
  return out;
}

function seededMoneyFlowSeries(count: number): Candle[] {
  const rng = new Lcg(0x6d66_6934n);
  const startMs = 1_709_000_000_000;
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let price = 150;
  for (let i = 0; i < count; i += 1) {
    // Include a monotonic upward stretch around bars 80..105 so falling flow hits 0 (MFI = 100).
    let open = price;
    let close: number;
    let high: number;
    let low: number;
    if (i >= 80 && i <= 105) {
      close = open + 0.8 + rng.next() * 0.4;
      high = close + 0.3;
      low = open - 0.1;
    } else if (i % 19 === 0 && i > 0) {
      // Identical candle to exercise unchanged typical price (contributes to neither side).
      const prev = out[i - 1];
      if (prev !== undefined) {
        open = prev.open;
        high = prev.high;
        low = prev.low;
        close = prev.close;
      } else {
        close = open;
        high = open + 1;
        low = open - 1;
      }
    } else {
      close = Math.max(5, open * (1 + (rng.next() - 0.5) * 0.04));
      high = Math.max(open, close) * (1 + rng.next() * 0.01);
      low = Math.min(open, close) * (1 - rng.next() * 0.01);
    }
    const volume = 100 + rng.next() * 2000;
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

describe('money-flow-index indicator', () => {
  const indicator = findBundled('money-flow-index');
  if (indicator === undefined) throw new Error('money-flow-index is not bundled');
  const source = indicator.source;

  const seriesList: ReadonlyArray<readonly [string, readonly Candle[]]> = [
    ['syntheticBars(400)', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededMoneyFlowSeries(240)', seededMoneyFlowSeries(240)],
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly length: number;
    readonly upperLevel: number;
    readonly lowerLevel: number;
    readonly pineTsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'defaults (14, 80, 20)',
      length: 14,
      upperLevel: 80,
      lowerLevel: 20,
      pineTsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default (8, 75, 25)',
      length: 8,
      upperLevel: 75,
      lowerLevel: 25,
      pineTsInputs: { length: 8, upperLevel: 75, lowerLevel: 25 },
      adapterInputs: {
        length: { kind: 'int', value: 8 },
        upperLevel: { kind: 'int', value: 75 },
        lowerLevel: { kind: 'int', value: 25 },
      },
    },
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const c of cases) {
      it(`matches reference on ${seriesName} with ${c.label}`, async () => {
        const expected = referenceMfi(bars, c.length);
        const warmup = c.length;

        const pineTs = await runOnPineTs(source, bars, c.pineTsInputs);
        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `mfi-${seriesName}-${c.length}-${c.upperLevel}-${c.lowerLevel}`,
          bars,
          source,
          c.adapterInputs,
        );
        expect(adapter.error).toBeNull();

        const tsSeries = pineTs.plots.get('MFI');
        expect(tsSeries, 'PineTS plot MFI').toBeDefined();
        if (tsSeries === undefined) return;
        const adapterSeries = adapterPlotValues(
          adapter.output.plots.find((p) => p.title === 'MFI')?.values,
        );

        expect(tsSeries.length).toBe(bars.length);
        expect(adapterSeries.length).toBe(bars.length);

        for (let i = 0; i < warmup; i += 1) {
          expect(tsSeries[i], `PineTS MFI warm-up bar ${i}`).toBeNull();
          expect(adapterSeries[i], `adapter MFI warm-up bar ${i}`).toBeNull();
          expect(expected[i], `ref MFI warm-up bar ${i}`).toBeNull();
        }

        for (let i = warmup; i < bars.length; i += 1) {
          expect(expected[i], `ref MFI bar ${i}`).not.toBeNull();
          expectNear(tsSeries[i] ?? null, expected[i] ?? null, `PineTS MFI bar ${i}`);
          expectNear(adapterSeries[i] ?? null, expected[i] ?? null, `adapter MFI bar ${i}`);
        }

        expect(pineTs.plots.get('Overbought')?.at(-1)).toBe(c.upperLevel);
        expect(pineTs.plots.get('Midline')?.at(-1)).toBe(50);
        expect(pineTs.plots.get('Oversold')?.at(-1)).toBe(c.lowerLevel);
        expect(adapter.output.hlines.find((h) => h.title === 'Overbought')?.value).toBe(
          c.upperLevel,
        );
        expect(adapter.output.hlines.find((h) => h.title === 'Midline')?.value).toBe(50);
        expect(adapter.output.hlines.find((h) => h.title === 'Oversold')?.value).toBe(c.lowerLevel);
      });
    }
  }
});
