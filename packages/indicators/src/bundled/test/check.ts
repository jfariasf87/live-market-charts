// What the tests of the indicators IN-1 added share: running a script through the app's engine
// with inputs given by plain values, reading its plots by title, comparing a series with its
// reference, and the textbook averages written as plain loops over numbers, `null` for `na`.
// Each reference starts as Pine's builtins do: an average is `na` until its window is full of
// values, and an EMA or RMA starts from the simple average of its first full window.
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle, StoredInput } from '@md/protocol/base';
import type { InputValues, SecurityDataSource } from '@md/protocol/pine';
import { expect } from 'vitest';
import { expectNear } from './pinets.ts';
import { runScript } from './run.ts';

export type Series = readonly (number | null)[];
export type Plain = string | number | boolean;

let runs = 0;

/** `values` as the stored inputs of `source`, each of its input's kind. */
export async function inputsFor(
  source: string,
  values: Readonly<Record<string, Plain>>,
): Promise<InputValues> {
  const compiled = await createPineTsEngine().compile(source);
  const out: Record<string, StoredInput> = {};
  for (const [id, value] of Object.entries(values)) {
    const input = compiled.inputs.find((each) => each.id === id);
    if (input === undefined) throw new Error(`The script has no input ${id}.`);
    const kind = input.defaultValue.kind;
    if (kind === 'bool') out[id] = { kind, value: Boolean(value) };
    else if (kind === 'string' || kind === 'source') out[id] = { kind, value: String(value) };
    else if (kind === 'int') out[id] = { kind, value: Math.trunc(Number(value)) };
    else if (kind === 'float') out[id] = { kind, value: Number(value) };
    else throw new Error(`Input ${id} is a ${kind}.`);
  }
  return out;
}

/** A run of `source` over `candles` with `values`, which must end without an error. */
export async function outputOf(
  source: string,
  candles: readonly Candle[],
  values: Readonly<Record<string, Plain>> = {},
  visible: readonly [number, number] | null = null,
  /** Where the script's `request.*` calls read other series. */
  security?: SecurityDataSource,
): Promise<DecodedOutputSnapshot> {
  runs += 1;
  const engine = createPineTsEngine(security === undefined ? {} : { security });
  const inputs = await inputsFor(source, values);
  const result = await runScript(engine, `in1-${runs}`, candles, source, inputs, visible);
  expect(result.error, JSON.stringify(values)).toBeNull();
  return result.output;
}

/** A plot's values by its title, `null` for `na`. */
export function plotOf(output: DecodedOutputSnapshot, title: string): Series {
  const plot = output.plots.find((each) => each.title === title);
  expect(plot, `plot ${title}`).toBeDefined();
  return Array.from(plot?.values ?? [], (value) => (Number.isFinite(value) ? value : null));
}

/** A marker's bars by its title: `true` where it shows. */
export function markerOf(output: DecodedOutputSnapshot, title: string): boolean[] {
  const marker = output.markers.find((each) => each.title === title);
  expect(marker, `marker ${title}`).toBeDefined();
  return Array.from(marker?.values ?? [], (value) => Number.isFinite(value) && value !== 0);
}

/** `actual` is `expected` bar by bar, to what PineTS keeps (`expectNear`). */
export function expectSeries(actual: Series, expected: Series, what: string): void {
  expect(actual.length, `${what}: bars`).toBe(expected.length);
  expected.forEach((value, i) => {
    expectNear(actual[i] ?? null, value, `${what}[${i}]`);
  });
}

/** Whether any of `series` has a value. */
export function drawsSomething(series: Series): boolean {
  return series.some((value) => value !== null);
}

// MARK: References

export const closes = (candles: readonly Candle[]): Series => candles.map((c) => c.close);
export const highs = (candles: readonly Candle[]): Series => candles.map((c) => c.high);
export const lows = (candles: readonly Candle[]): Series => candles.map((c) => c.low);
export const volumes = (candles: readonly Candle[]): Series => candles.map((c) => c.volume);
export const hl2 = (candles: readonly Candle[]): Series => candles.map((c) => (c.high + c.low) / 2);

/** The window of `length` values ending at `i`, or `null` when one is missing. */
export function windowAt(source: Series, i: number, length: number): number[] | null {
  if (i - length + 1 < 0) return null;
  const out: number[] = [];
  for (let k = i - length + 1; k <= i; k += 1) {
    const value = source[k];
    if (value === null || value === undefined) return null;
    out.push(value);
  }
  return out;
}

export function sma(source: Series, length: number): Series {
  return source.map((_, i) => {
    const window = windowAt(source, i, length);
    return window === null ? null : window.reduce((a, b) => a + b, 0) / length;
  });
}

export function sum(source: Series, length: number): Series {
  return source.map((_, i) => {
    const window = windowAt(source, i, length);
    return window === null ? null : window.reduce((a, b) => a + b, 0);
  });
}

export function wma(source: Series, length: number): Series {
  const norm = (length * (length + 1)) / 2;
  return source.map((_, i) => {
    const window = windowAt(source, i, length);
    return window === null ? null : window.reduce((a, b, k) => a + b * (k + 1), 0) / norm;
  });
}

/** An exponential average with weight `alpha`, from the simple average of its first full window. */
function smoothed(source: Series, length: number, alpha: number): Series {
  const out: (number | null)[] = [];
  let previous: number | null = null;
  source.forEach((value, i) => {
    if (previous === null) {
      const window = windowAt(source, i, length);
      previous = window === null ? null : window.reduce((a, b) => a + b, 0) / length;
    } else if (value !== null) {
      previous = alpha * value + (1 - alpha) * previous;
    }
    out.push(previous);
  });
  return out;
}

export const ema = (source: Series, length: number): Series =>
  smoothed(source, length, 2 / (length + 1));
export const rma = (source: Series, length: number): Series => smoothed(source, length, 1 / length);

export function highest(source: Series, length: number): Series {
  return source.map((_, i) => {
    const window = windowAt(source, i, length);
    return window === null ? null : Math.max(...window);
  });
}

export function lowest(source: Series, length: number): Series {
  return source.map((_, i) => {
    const window = windowAt(source, i, length);
    return window === null ? null : Math.min(...window);
  });
}

/** Wilder's true range: the first bar's is its high less its low. */
export function trueRange(candles: readonly Candle[]): Series {
  return candles.map((c, i) => {
    const before = candles[i - 1];
    if (before === undefined) return c.high - c.low;
    return Math.max(
      c.high - c.low,
      Math.abs(c.high - before.close),
      Math.abs(c.low - before.close),
    );
  });
}

export const atr = (candles: readonly Candle[], length: number): Series =>
  rma(trueRange(candles), length);

/** Element-wise `f` of two series, `null` where either is. */
export function zip(a: Series, b: Series, f: (x: number, y: number) => number | null): Series {
  return a.map((x, i) => {
    const y = b[i];
    return x === null || y === null || y === undefined ? null : f(x, y);
  });
}

/** `source` `bars` back, `null` before the first. */
export function shifted(source: Series, bars: number): Series {
  return source.map((_, i) => (i - bars < 0 ? null : (source[i - bars] ?? null)));
}
