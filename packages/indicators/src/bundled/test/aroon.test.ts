import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { findBundled } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

interface AroonReference {
  readonly up: readonly (number | null)[];
  readonly down: readonly (number | null)[];
}

function referenceAroon(candles: readonly Candle[], length: number): AroonReference {
  const n = candles.length;
  const up: (number | null)[] = new Array(n).fill(null);
  const down: (number | null)[] = new Array(n).fill(null);

  for (let i = length; i < n; i += 1) {
    const current = candles[i];
    if (current === undefined) continue;
    let maxHigh = current.high;
    let barsSinceHigh = 0;
    let minLow = current.low;
    let barsSinceLow = 0;
    for (let offset = 1; offset <= length; offset += 1) {
      const prior = candles[i - offset];
      if (prior === undefined) continue;
      if (prior.high > maxHigh) {
        maxHigh = prior.high;
        barsSinceHigh = offset;
      }
      if (prior.low < minLow) {
        minLow = prior.low;
        barsSinceLow = offset;
      }
    }
    up[i] = (100 * (length - barsSinceHigh)) / length;
    down[i] = (100 * (length - barsSinceLow)) / length;
  }

  return { up, down };
}

function seededWaveSeries(count: number): Candle[] {
  const rng = new Lcg(0x6172_6f6en);
  const startMs = 1_706_000_000_000;
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    // Quantize prices to 0.25 ticks so repeated highs/lows test tie-breaking too.
    const raw = 120 + Math.sin(i * 0.13) * 15 + (rng.next() - 0.5) * 4;
    const base = Math.round(raw * 4) / 4;
    const high = base + Math.round((0.5 + rng.next() * 2) * 4) / 4;
    const low = base - Math.round((0.5 + rng.next() * 2) * 4) / 4;
    const open = base;
    const close = low + (high - low) * rng.next();
    out.push({
      openTime: startMs + i * spacingMs,
      closeTime: startMs + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume: 300 + rng.next() * 800,
    });
  }
  return out;
}

function adapterPlotValues(values: Float64Array | undefined): (number | null)[] {
  expect(values).toBeDefined();
  if (values === undefined) return [];
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

describe('aroon indicator', () => {
  const indicator = findBundled('aroon');
  if (indicator === undefined) throw new Error('aroon is not bundled');
  const source = indicator.source;

  const seriesList: ReadonlyArray<readonly [string, readonly Candle[]]> = [
    ['syntheticBars(400)', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededWaveSeries(240)', seededWaveSeries(240)],
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly length: number;
    readonly pineTsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'default (25)',
      length: 25,
      pineTsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default (10)',
      length: 10,
      pineTsInputs: { length: 10 },
      adapterInputs: { length: { kind: 'int', value: 10 } },
    },
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const c of cases) {
      it(`matches reference on ${seriesName} with ${c.label}`, async () => {
        const ref = referenceAroon(bars, c.length);

        const pineTs = await runOnPineTs(source, bars, c.pineTsInputs);
        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `aroon-${seriesName}-${c.length}`,
          bars,
          source,
          c.adapterInputs,
        );
        expect(adapter.error).toBeNull();

        const pairs: ReadonlyArray<readonly [string, readonly (number | null)[]]> = [
          ['Aroon Up', ref.up],
          ['Aroon Down', ref.down],
        ];

        for (const [title, expected] of pairs) {
          const tsSeries = pineTs.plots.get(title);
          expect(tsSeries, `PineTS plot ${title}`).toBeDefined();
          if (tsSeries === undefined) continue;
          const adapterSeries = adapterPlotValues(
            adapter.output.plots.find((p) => p.title === title)?.values,
          );

          expect(tsSeries.length).toBe(bars.length);
          expect(adapterSeries.length).toBe(bars.length);

          for (let i = 0; i < c.length; i += 1) {
            expect(tsSeries[i], `PineTS ${title} warm-up bar ${i}`).toBeNull();
            expect(adapterSeries[i], `adapter ${title} warm-up bar ${i}`).toBeNull();
            expect(expected[i], `ref ${title} warm-up bar ${i}`).toBeNull();
          }

          for (let i = c.length; i < bars.length; i += 1) {
            expect(expected[i], `ref ${title} bar ${i}`).not.toBeNull();
            expectNear(tsSeries[i] ?? null, expected[i] ?? null, `PineTS ${title} bar ${i}`);
            expectNear(adapterSeries[i] ?? null, expected[i] ?? null, `adapter ${title} bar ${i}`);
          }
        }

        expect(pineTs.plots.get('Upper')?.at(-1)).toBe(70);
        expect(pineTs.plots.get('Lower')?.at(-1)).toBe(30);
        expect(adapter.output.hlines.find((h) => h.title === 'Upper')?.value).toBe(70);
        expect(adapter.output.hlines.find((h) => h.title === 'Lower')?.value).toBe(30);
      });
    }
  }
});
