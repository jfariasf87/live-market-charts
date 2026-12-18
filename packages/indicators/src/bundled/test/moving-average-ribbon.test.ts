import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear, runOnPineTs } from './pinets.ts';
import { candleAt, runScript } from './run.ts';

type MaKind = 'SMA' | 'EMA' | 'WMA' | 'HMA';
type SourceName = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'hlcc4' | 'ohlc4';

interface RibbonParams {
  readonly kind: MaKind;
  readonly source: SourceName;
  readonly first: number;
  readonly step: number;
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

function smaSeries(values: readonly (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < values.length; i += 1) {
    if (i < length - 1) {
      out.push(null);
      continue;
    }
    let sum = 0;
    let valid = true;
    for (let j = i - length + 1; j <= i; j += 1) {
      const v = values[j];
      if (v === null || v === undefined) {
        valid = false;
        break;
      }
      sum += v;
    }
    out.push(valid ? sum / length : null);
  }
  return out;
}

function emaSeries(values: readonly (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = [];
  const alpha = 2 / (length + 1);
  let seedSum = 0;
  let seedCount = 0;
  let prev: number | null = null;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v === null || v === undefined) {
      out.push(null);
      continue;
    }
    if (prev === null) {
      seedSum += v;
      seedCount += 1;
      if (seedCount < length) {
        out.push(null);
      } else {
        prev = seedSum / length;
        out.push(prev);
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out.push(prev);
    }
  }
  return out;
}

function wmaSeries(values: readonly (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = [];
  const denom = (length * (length + 1)) / 2;
  for (let i = 0; i < values.length; i += 1) {
    if (i < length - 1) {
      out.push(null);
      continue;
    }
    let weighted = 0;
    let valid = true;
    for (let k = 0; k < length; k += 1) {
      const v = values[i - length + 1 + k];
      if (v === null || v === undefined) {
        valid = false;
        break;
      }
      weighted += v * (k + 1);
    }
    out.push(valid ? weighted / denom : null);
  }
  return out;
}

function hmaSeries(values: readonly (number | null)[], length: number): (number | null)[] {
  const half = Math.max(1, Math.floor(length / 2));
  const sqrtLen = Math.max(1, Math.round(Math.sqrt(length)));
  const wHalf = wmaSeries(values, half);
  const wFull = wmaSeries(values, length);
  const diff: (number | null)[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const a = wHalf[i];
    const b = wFull[i];
    diff.push(a === null || a === undefined || b === null || b === undefined ? null : 2 * a - b);
  }
  return wmaSeries(diff, sqrtLen);
}

function ribbonReference(candles: readonly Candle[], params: RibbonParams): (number | null)[][] {
  const src: (number | null)[] = candles.map((bar) => pickSource(bar, params.source));
  const lines: (number | null)[][] = [];
  for (let idx = 0; idx < 6; idx += 1) {
    const len = params.first + idx * params.step;
    switch (params.kind) {
      case 'SMA':
        lines.push(smaSeries(src, len));
        break;
      case 'EMA':
        lines.push(emaSeries(src, len));
        break;
      case 'WMA':
        lines.push(wmaSeries(src, len));
        break;
      case 'HMA':
        lines.push(hmaSeries(src, len));
        break;
    }
  }
  return lines;
}

function warmupCount(kind: MaKind, length: number): number {
  if (kind !== 'HMA') return length - 1;
  const sqrtLen = Math.max(1, Math.round(Math.sqrt(length)));
  return length + sqrtLen - 2;
}

function seededDriftBars(count: number): Candle[] {
  let state = 5511;
  const next = () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  const bars: Candle[] = [];
  let price = 310;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = Math.max(20, open + Math.sin(i * 0.07) * 2.5 + (next() - 0.5) * 3.0);
    const high = Math.max(open, close) + 0.4 + next() * 2.0;
    const low = Math.max(5, Math.min(open, close) - 0.4 - next() * 2.0);
    bars.push(candleAt(i, 3_600_000, open, high, low, close, 350 + next() * 650));
    price = close;
  }
  return bars;
}

function adapterValues(values: Float64Array): (number | null)[] {
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

describe('moving-average-ribbon', () => {
  const source = BUNDLED_SOURCES['moving-average-ribbon'];
  const seriesList: ReadonlyArray<readonly [string, Candle[]]> = [
    ['syntheticBars', syntheticBars(400, { spacingMs: 3_600_000 })],
    ['seededDriftBars', seededDriftBars(260)],
  ];
  const cases: ReadonlyArray<readonly [string, RibbonParams, boolean]> = [
    ['defaults (EMA)', { kind: 'EMA', source: 'close', first: 20, step: 10 }, true],
    ['switch SMA', { kind: 'SMA', source: 'close', first: 20, step: 10 }, false],
    ['switch WMA', { kind: 'WMA', source: 'close', first: 20, step: 10 }, false],
    ['switch HMA', { kind: 'HMA', source: 'close', first: 20, step: 10 }, false],
    ['non-default all inputs (HMA)', { kind: 'HMA', source: 'hl2', first: 7, step: 5 }, false],
  ];

  for (const [seriesName, bars] of seriesList) {
    for (const [caseName, params, isDefault] of cases) {
      it(`matches reference on ${seriesName} (${caseName}) on PineTS and through the adapter`, async () => {
        const ref = ribbonReference(bars, params);
        const pineTsInputs: Record<string, unknown> = isDefault ? {} : { ...params };
        const adapterInputs: InputValues = isDefault
          ? {}
          : {
              kind: { kind: 'string', value: params.kind },
              source: { kind: 'source', value: params.source },
              first: { kind: 'int', value: params.first },
              step: { kind: 'int', value: params.step },
            };

        const tsRun = await runOnPineTs(source, bars, pineTsInputs);
        const engine = createPineTsEngine();
        const adapterRun = await runScript(
          engine,
          `ribbon-${seriesName}-${caseName}`,
          bars,
          source,
          adapterInputs,
        );
        expect(adapterRun.error).toBeNull();

        for (let lineIdx = 0; lineIdx < 6; lineIdx += 1) {
          const title = `Average ${lineIdx + 1}`;
          const len = params.first + lineIdx * params.step;
          const expectedWarmup = warmupCount(params.kind, len);
          const expected = ref[lineIdx] ?? [];

          const tsLine = tsRun.plots.get(title) ?? [];
          const adapterPlot = adapterRun.output.plots.find((p) => p.title === title);
          expect(adapterPlot, `adapter plot ${title}`).toBeDefined();
          const wLine = adapterValues(adapterPlot?.values ?? new Float64Array());

          for (let i = 0; i < expectedWarmup; i += 1) {
            expect(tsLine[i], `ts ${title} warmup ${i}`).toBeNull();
            expect(wLine[i], `adapter ${title} warmup ${i}`).toBeNull();
          }
          expect(tsLine[expectedWarmup], `ts ${title} first value`).not.toBeNull();
          expect(wLine[expectedWarmup], `adapter ${title} first value`).not.toBeNull();

          for (let i = 0; i < bars.length; i += 1) {
            expectNear(tsLine[i] ?? null, expected[i] ?? null, `ts ${title}[${i}]`);
            expectNear(wLine[i] ?? null, expected[i] ?? null, `adapter ${title}[${i}]`);
          }
        }
      }, 30_000);
    }
  }
});
