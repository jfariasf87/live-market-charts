import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { findBundled } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

function referenceCmf(candles: readonly Candle[], length: number): (number | null)[] {
  const n = candles.length;
  const mfv: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i += 1) {
    const cur = candles[i];
    if (cur === undefined) continue;
    const range = cur.high - cur.low;
    mfv[i] =
      range === 0 ? 0 : ((cur.close - cur.low - (cur.high - cur.close)) / range) * cur.volume;
  }

  const out: (number | null)[] = new Array(n).fill(null);
  for (let i = length - 1; i < n; i += 1) {
    let sumMfv = 0;
    let sumVol = 0;
    for (let k = i - length + 1; k <= i; k += 1) {
      sumMfv += mfv[k] ?? 0;
      sumVol += candles[k]?.volume ?? 0;
    }
    out[i] = sumVol === 0 ? 0 : sumMfv / sumVol;
  }
  return out;
}

function seededDojiSeries(count: number): Candle[] {
  const rng = new Lcg(0x636d_6635n);
  const startMs = 1_710_000_000_000;
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let price = 60;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    // Include zero-range bars (high === low) to exercise the 0-multiplier branch.
    if (i % 13 === 0) {
      out.push({
        openTime: startMs + i * spacingMs,
        closeTime: startMs + (i + 1) * spacingMs - 1,
        open,
        high: open,
        low: open,
        close: open,
        volume: 250 + rng.next() * 750,
      });
      continue;
    }
    const close = Math.max(5, open * (1 + (rng.next() - 0.5) * 0.04));
    const high = Math.max(open, close) * (1 + rng.next() * 0.015);
    const low = Math.min(open, close) * (1 - rng.next() * 0.015);
    out.push({
      openTime: startMs + i * spacingMs,
      closeTime: startMs + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume: 100 + rng.next() * 1400,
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

describe('chaikin-money-flow indicator', () => {
  const indicator = findBundled('chaikin-money-flow');
  if (indicator === undefined) throw new Error('chaikin-money-flow is not bundled');
  const source = indicator.source;

  const seriesList: ReadonlyArray<readonly [string, readonly Candle[]]> = [
    ['syntheticBars(400)', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededDojiSeries(240)', seededDojiSeries(240)],
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly length: number;
    readonly pineTsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'default (length=20)',
      length: 20,
      pineTsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'non-default (length=10)',
      length: 10,
      pineTsInputs: { length: 10 },
      adapterInputs: { length: { kind: 'int', value: 10 } },
    },
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const c of cases) {
      it(`matches reference on ${seriesName} with ${c.label}`, async () => {
        const expected = referenceCmf(bars, c.length);
        const warmup = c.length - 1;

        const pineTs = await runOnPineTs(source, bars, c.pineTsInputs);
        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `cmf-${seriesName}-${c.length}`,
          bars,
          source,
          c.adapterInputs,
        );
        expect(adapter.error).toBeNull();

        const tsSeries = pineTs.plots.get('CMF');
        expect(tsSeries, 'PineTS plot CMF').toBeDefined();
        if (tsSeries === undefined) return;
        const adapterSeries = adapterPlotValues(
          adapter.output.plots.find((p) => p.title === 'CMF')?.values,
        );

        expect(tsSeries.length).toBe(bars.length);
        expect(adapterSeries.length).toBe(bars.length);

        for (let i = 0; i < warmup; i += 1) {
          expect(tsSeries[i], `PineTS CMF warm-up bar ${i}`).toBeNull();
          expect(adapterSeries[i], `adapter CMF warm-up bar ${i}`).toBeNull();
          expect(expected[i], `ref CMF warm-up bar ${i}`).toBeNull();
        }

        for (let i = warmup; i < bars.length; i += 1) {
          expect(expected[i], `ref CMF bar ${i}`).not.toBeNull();
          expectNear(tsSeries[i] ?? null, expected[i] ?? null, `PineTS CMF bar ${i}`);
          expectNear(adapterSeries[i] ?? null, expected[i] ?? null, `adapter CMF bar ${i}`);
        }

        expect(pineTs.plots.get('Zero')?.at(-1)).toBe(0);
        expect(adapter.output.hlines.find((h) => h.title === 'Zero')?.value).toBe(0);
      });
    }
  }
});
