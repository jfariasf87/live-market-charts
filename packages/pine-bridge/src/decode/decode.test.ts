import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { OutputDelta, PineOutputSnapshot } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { decodeBoolChannel, decodeDelta, decodeNumberChannel, decodeSnapshot } from './index.ts';

const FIXTURES_DIR = resolve(import.meta.dirname, '../../../protocol/test/fixtures/pine/runs');

interface RunFixture {
  readonly script: string;
  readonly deltas: OutputDelta[];
  readonly snapshot: PineOutputSnapshot;
}

function loadRunFixture(name: string): RunFixture {
  return JSON.parse(readFileSync(resolve(FIXTURES_DIR, `${name}.json`), 'utf8')) as RunFixture;
}

describe('decode', () => {
  it('decodes number channels to Float64Array with NaN for null', () => {
    const arr = decodeNumberChannel([1.5, null, 0, -42.25, null]);
    expect(arr).toBeInstanceOf(Float64Array);
    expect(arr.length).toBe(5);
    expect(arr[0]).toBe(1.5);
    expect(Number.isNaN(arr[1])).toBe(true);
    expect(arr[2]).toBe(0);
    expect(arr[3]).toBe(-42.25);
    expect(Number.isNaN(arr[4])).toBe(true);
  });

  it('decodes boolean channels to Uint8Array of 0 and 1', () => {
    const arr = decodeBoolChannel([false, true, true, false]);
    expect(arr).toBeInstanceOf(Uint8Array);
    expect(Array.from(arr)).toEqual([0, 1, 1, 0]);
  });

  it('decodes every channel kind in snapshot fixtures accurately', () => {
    const seriesKinds = loadRunFixture('series-kinds');
    const decoded = decodeSnapshot(seriesKinds.snapshot);

    expect(decoded.barCount).toBe(seriesKinds.snapshot.barCount);
    expect(decoded.overlay).toBe(seriesKinds.snapshot.overlay);

    expect(decoded.plots.length).toBeGreaterThan(0);
    const firstPlot = decoded.plots[0];
    const rawPlot = seriesKinds.snapshot.plots[0];
    expect(firstPlot?.values).toBeInstanceOf(Float64Array);
    expect(firstPlot?.colors).toBeInstanceOf(Float64Array);
    if (firstPlot && rawPlot) {
      for (let i = 0; i < rawPlot.values.length; i += 1) {
        if (rawPlot.values[i] === null) {
          expect(Number.isNaN(firstPlot.values[i])).toBe(true);
        } else {
          expect(firstPlot.values[i]).toBe(rawPlot.values[i]);
        }
      }
    }

    expect(decoded.markers.length).toBeGreaterThan(0);
    const firstMarker = decoded.markers[0];
    const rawMarker = seriesKinds.snapshot.markers[0];
    expect(firstMarker?.values).toBeInstanceOf(Uint8Array);
    expect(firstMarker?.prices).toBeInstanceOf(Float64Array);
    expect(firstMarker?.colors).toBeInstanceOf(Float64Array);
    expect(firstMarker?.textColors).toBeInstanceOf(Float64Array);
    expect(firstMarker?.texts).toEqual(rawMarker?.texts);

    expect(decoded.arrows[0]?.values).toBeInstanceOf(Float64Array);
    expect(decoded.backgrounds[0]?.colors).toBeInstanceOf(Float64Array);
    expect(decoded.barColors[0]?.colors).toBeInstanceOf(Float64Array);
    expect(decoded.fills[0]?.colors).toBeInstanceOf(Float64Array);
    expect(decoded.fills[0]?.gradientTops).toBeInstanceOf(Float64Array);
    expect(decoded.candles[0]?.opens).toBeInstanceOf(Float64Array);
    expect(decoded.candles[0]?.borderColors).toBeInstanceOf(Float64Array);
  });

  it('decodes strategy report and incremental deltas', () => {
    const strategy = loadRunFixture('strategy');
    const decodedSnapshot = decodeSnapshot(strategy.snapshot);
    expect(decodedSnapshot.strategy?.equity).toBeInstanceOf(Float64Array);
    expect(decodedSnapshot.strategy?.trades).toEqual(strategy.snapshot.strategy?.trades);

    for (const delta of strategy.deltas) {
      const decoded = decodeDelta(delta);
      if (decoded.base === null) {
        expect(decoded.full.strategy?.equity).toBeInstanceOf(Float64Array);
      } else if (decoded.strategy !== null) {
        expect(decoded.strategy.equity).toBeInstanceOf(Float64Array);
      }
    }
  });
});
