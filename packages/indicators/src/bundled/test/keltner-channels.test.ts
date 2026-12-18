import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { candleAt, runScript } from './run.ts';

type SourceName = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'hlcc4' | 'ohlc4';

interface KeltnerParams {
  readonly length: number;
  readonly source: SourceName;
  readonly atrLength: number;
  readonly mult: number;
}

interface KeltnerReference {
  readonly basis: readonly (number | null)[];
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

function emaSeries(values: readonly number[], length: number): (number | null)[] {
  const out: (number | null)[] = [];
  const alpha = 2 / (length + 1);
  let sum = 0;
  let prev = Number.NaN;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i] ?? 0;
    if (i < length - 1) {
      sum += v;
      out.push(null);
    } else if (i === length - 1) {
      sum += v;
      prev = sum / length;
      out.push(prev);
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out.push(prev);
    }
  }
  return out;
}

function rmaSeries(values: readonly number[], length: number): (number | null)[] {
  const out: (number | null)[] = [];
  const alpha = 1 / length;
  let sum = 0;
  let prev = Number.NaN;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i] ?? 0;
    if (i < length - 1) {
      sum += v;
      out.push(null);
    } else if (i === length - 1) {
      sum += v;
      prev = sum / length;
      out.push(prev);
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out.push(prev);
    }
  }
  return out;
}

function keltnerReference(candles: readonly Candle[], params: KeltnerParams): KeltnerReference {
  const src = candles.map((bar) => pickSource(bar, params.source));
  const tr: number[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const bar = candles[i];
    if (bar === undefined) continue;
    if (i === 0) {
      tr.push(bar.high - bar.low);
    } else {
      const prevClose = candles[i - 1]?.close ?? bar.open;
      tr.push(
        Math.max(bar.high - bar.low, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose)),
      );
    }
  }
  const basis = emaSeries(src, params.length);
  const atr = rmaSeries(tr, params.atrLength);
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const b = basis[i];
    const a = atr[i];
    if (b === null || b === undefined || a === null || a === undefined) {
      upper.push(null);
      lower.push(null);
    } else {
      upper.push(b + params.mult * a);
      lower.push(b - params.mult * a);
    }
  }
  return { basis, upper, lower };
}

function seededGapBars(count: number): Candle[] {
  let state = 2026;
  const next = () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  const bars: Candle[] = [];
  let prevClose = 120;
  for (let i = 0; i < count; i += 1) {
    // Include occasional overnight-style gaps so true range differs from high - low.
    const gap = i % 11 === 0 ? (next() - 0.5) * 6 : 0;
    const open = Math.max(10, prevClose + gap);
    const close = Math.max(10, open + (next() - 0.5) * 3.5);
    const high = Math.max(open, close) + 0.2 + next() * 1.5;
    const low = Math.max(1, Math.min(open, close) - 0.2 - next() * 1.5);
    bars.push(candleAt(i, 3_600_000, open, high, low, close, 400 + next() * 600));
    prevClose = close;
  }
  return bars;
}

function adapterValues(values: Float64Array): (number | null)[] {
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

describe('keltner-channels', () => {
  const source = BUNDLED_SOURCES['keltner-channels'];
  const seriesList: ReadonlyArray<readonly [string, Candle[]]> = [
    ['syntheticBars', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededGapBars', seededGapBars(300)],
  ];
  const paramSets: ReadonlyArray<readonly [string, KeltnerParams, boolean]> = [
    ['defaults', { length: 20, source: 'close', atrLength: 10, mult: 2 }, true],
    ['non-default inputs', { length: 12, source: 'hlc3', atrLength: 16, mult: 1.5 }, false],
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const [caseName, params, isDefault] of paramSets) {
      it(`matches reference on ${seriesName} (${caseName}) on PineTS and through the adapter`, async () => {
        const ref = keltnerReference(bars, params);
        const pineTsInputs: Record<string, unknown> = isDefault ? {} : { ...params };
        const adapterInputs: InputValues = isDefault
          ? {}
          : {
              length: { kind: 'int', value: params.length },
              source: { kind: 'source', value: params.source },
              atrLength: { kind: 'int', value: params.atrLength },
              mult: { kind: 'float', value: params.mult },
            };

        const tsRun = await runOnPineTs(source, bars, pineTsInputs);
        const tsBasis = tsRun.plots.get('Basis') ?? [];
        const tsUpper = tsRun.plots.get('Upper') ?? [];
        const tsLower = tsRun.plots.get('Lower') ?? [];

        const bandWarmup = Math.max(params.length, params.atrLength) - 1;
        for (let i = 0; i < params.length - 1; i += 1) {
          expect(tsBasis[i], `ts basis warmup ${i}`).toBeNull();
        }
        for (let i = 0; i < bandWarmup; i += 1) {
          expect(tsUpper[i], `ts upper warmup ${i}`).toBeNull();
          expect(tsLower[i], `ts lower warmup ${i}`).toBeNull();
        }
        for (let i = 0; i < bars.length; i += 1) {
          expectNear(tsBasis[i] ?? null, ref.basis[i] ?? null, `ts basis[${i}]`);
          expectNear(tsUpper[i] ?? null, ref.upper[i] ?? null, `ts upper[${i}]`);
          expectNear(tsLower[i] ?? null, ref.lower[i] ?? null, `ts lower[${i}]`);
        }

        const engine = createPineTsEngine();
        const adapterRun = await runScript(
          engine,
          `keltner-${seriesName}-${caseName}`,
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
        const wBasis = getAdapter('Basis');
        const wUpper = getAdapter('Upper');
        const wLower = getAdapter('Lower');

        for (let i = 0; i < params.length - 1; i += 1) {
          expect(wBasis[i], `adapter basis warmup ${i}`).toBeNull();
        }
        for (let i = 0; i < bandWarmup; i += 1) {
          expect(wUpper[i], `adapter upper warmup ${i}`).toBeNull();
          expect(wLower[i], `adapter lower warmup ${i}`).toBeNull();
        }
        for (let i = 0; i < bars.length; i += 1) {
          expectNear(wBasis[i] ?? null, ref.basis[i] ?? null, `adapter basis[${i}]`);
          expectNear(wUpper[i] ?? null, ref.upper[i] ?? null, `adapter upper[${i}]`);
          expectNear(wLower[i] ?? null, ref.lower[i] ?? null, `adapter lower[${i}]`);
        }
      }, 30_000);
    }
  }
});
