import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { Lcg, syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { findBundled } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { runScript } from './run.ts';

function referenceAtr(
  candles: readonly Candle[],
  length: number,
  asPercent: boolean,
): (number | null)[] {
  const n = candles.length;
  const tr: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i += 1) {
    const cur = candles[i];
    if (cur === undefined) continue;
    if (i === 0) {
      tr[i] = cur.high - cur.low;
    } else {
      const prev = candles[i - 1];
      if (prev === undefined) continue;
      tr[i] = Math.max(
        cur.high - cur.low,
        Math.abs(cur.high - prev.close),
        Math.abs(cur.low - prev.close),
      );
    }
  }

  const out: (number | null)[] = new Array(n).fill(null);
  let sum = 0;
  let prevRma: number | null = null;
  const alpha = 1 / length;

  for (let i = 0; i < n; i += 1) {
    const trVal = tr[i] ?? 0;
    if (i < length - 1) {
      sum += trVal;
      continue;
    }
    if (i === length - 1) {
      prevRma = (sum + trVal) / length;
    } else if (prevRma !== null) {
      prevRma = alpha * trVal + (1 - alpha) * prevRma;
    }
    if (prevRma === null) continue;
    const close = candles[i]?.close ?? 0;
    out[i] = asPercent ? (close === 0 ? null : (100 * prevRma) / close) : prevRma;
  }
  return out;
}

function seededGapSeries(count: number): Candle[] {
  const rng = new Lcg(0x6174_7232n);
  const startMs = 1_707_000_000_000;
  const spacingMs = 3_600_000;
  const out: Candle[] = [];
  let prevClose = 400;
  for (let i = 0; i < count; i += 1) {
    // Include overnight-style gaps so prev-close terms dominate true range on some bars.
    const gap = i % 11 === 0 ? (rng.next() - 0.5) * 0.08 : 0;
    const open = Math.max(10, prevClose * (1 + gap));
    const close = Math.max(10, open * (1 + (rng.next() - 0.5) * 0.03));
    const high = Math.max(open, close) * (1 + rng.next() * 0.012);
    const low = Math.min(open, close) * (1 - rng.next() * 0.012);
    out.push({
      openTime: startMs + i * spacingMs,
      closeTime: startMs + (i + 1) * spacingMs - 1,
      open,
      high,
      low,
      close,
      volume: 150 + rng.next() * 900,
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

describe('atr indicator', () => {
  const indicator = findBundled('atr');
  if (indicator === undefined) throw new Error('atr is not bundled');
  const source = indicator.source;

  const seriesList: ReadonlyArray<readonly [string, readonly Candle[]]> = [
    ['syntheticBars(400)', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededGapSeries(240)', seededGapSeries(240)],
  ];

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly length: number;
    readonly asPercent: boolean;
    readonly pineTsInputs: Readonly<Record<string, unknown>>;
    readonly adapterInputs: InputValues;
  }> = [
    {
      label: 'defaults (length=14, asPercent=false)',
      length: 14,
      asPercent: false,
      pineTsInputs: {},
      adapterInputs: {},
    },
    {
      label: 'asPercent switched on (length=14, asPercent=true)',
      length: 14,
      asPercent: true,
      pineTsInputs: { asPercent: true },
      adapterInputs: { asPercent: { kind: 'bool', value: true } },
    },
    {
      label: 'all inputs non-default (length=7, asPercent=true)',
      length: 7,
      asPercent: true,
      pineTsInputs: { length: 7, asPercent: true },
      adapterInputs: {
        length: { kind: 'int', value: 7 },
        asPercent: { kind: 'bool', value: true },
      },
    },
    {
      label: 'non-default length with asPercent=false (length=7, asPercent=false)',
      length: 7,
      asPercent: false,
      pineTsInputs: { length: 7, asPercent: false },
      adapterInputs: {
        length: { kind: 'int', value: 7 },
        asPercent: { kind: 'bool', value: false },
      },
    },
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const c of cases) {
      it(`matches reference on ${seriesName} with ${c.label}`, async () => {
        const expected = referenceAtr(bars, c.length, c.asPercent);
        const warmup = c.length - 1;

        const pineTs = await runOnPineTs(source, bars, c.pineTsInputs);
        const engine = createPineTsEngine();
        const adapter = await runScript(
          engine,
          `atr-${seriesName}-${c.length}-${String(c.asPercent)}`,
          bars,
          source,
          c.adapterInputs,
        );
        expect(adapter.error).toBeNull();

        const tsSeries = pineTs.plots.get('ATR');
        expect(tsSeries, 'PineTS plot ATR').toBeDefined();
        if (tsSeries === undefined) return;
        const adapterSeries = adapterPlotValues(
          adapter.output.plots.find((p) => p.title === 'ATR')?.values,
        );

        expect(tsSeries.length).toBe(bars.length);
        expect(adapterSeries.length).toBe(bars.length);

        for (let i = 0; i < warmup; i += 1) {
          expect(tsSeries[i], `PineTS ATR warm-up bar ${i}`).toBeNull();
          expect(adapterSeries[i], `adapter ATR warm-up bar ${i}`).toBeNull();
          expect(expected[i], `ref ATR warm-up bar ${i}`).toBeNull();
        }

        for (let i = warmup; i < bars.length; i += 1) {
          expect(expected[i], `ref ATR bar ${i}`).not.toBeNull();
          expectNear(tsSeries[i] ?? null, expected[i] ?? null, `PineTS ATR bar ${i}`);
          expectNear(adapterSeries[i] ?? null, expected[i] ?? null, `adapter ATR bar ${i}`);
        }
      });
    }
  }
});
