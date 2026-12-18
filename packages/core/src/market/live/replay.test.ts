// `replayLive`: the live bars that came while a REST request was out, laid over its answer.
import type { Candle, EpochMs } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { replayLive } from './index.ts';

const MINUTE = 60_000;

/** Minute `index`, closing at `close`, with `volume` traded so far. */
function bar(index: number, close: number, volume = 10): Candle {
  return {
    openTime: index * MINUTE,
    closeTime: (index + 1) * MINUTE - 1,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume,
  };
}

function live(...candles: Candle[]): Map<EpochMs, Candle> {
  return new Map(candles.map((candle) => [candle.openTime, candle]));
}

describe('replayLive', () => {
  it('appends every live bar newer than the answer, not only the newest', () => {
    const fetched = [bar(0, 20), bar(1, 21), bar(2, 22)];
    expect(replayLive(fetched, live(bar(3, 23), bar(4, 24)))).toEqual([
      bar(0, 20),
      bar(1, 21),
      bar(2, 22),
      bar(3, 23),
      bar(4, 24),
    ]);
  });

  it('replaces the answer’s bar of the same open time with the live one', () => {
    const fetched = [bar(0, 20), bar(1, 21), bar(2, 22)];
    expect(replayLive(fetched, live(bar(1, 99, 10), bar(3, 23)))).toEqual([
      bar(0, 20),
      bar(1, 99, 10),
      bar(2, 22),
      bar(3, 23),
    ]);
  });

  it('keeps the answer’s bar when it traded more: the live one is an earlier account', () => {
    const fetched = [bar(0, 20), bar(1, 21, 50)];
    expect(replayLive(fetched, live(bar(1, 99, 49)))).toEqual(fetched);
    expect(replayLive(fetched, live(bar(1, 99, 50)))).toEqual([bar(0, 20), bar(1, 99, 50)]);
  });

  it('puts a live bar the answer lacks in its place, in open-time order', () => {
    const fetched = [bar(0, 20), bar(2, 22), bar(4, 24)];
    expect(replayLive(fetched, live(bar(3, 33), bar(1, 31), bar(5, 35)))).toEqual([
      bar(0, 20),
      bar(1, 31),
      bar(2, 22),
      bar(3, 33),
      bar(4, 24),
      bar(5, 35),
    ]);
  });

  it('drops a live bar older than the answer’s first: the answer starts the series', () => {
    const fetched = [bar(5, 25), bar(6, 26)];
    expect(replayLive(fetched, live(bar(4, 99), bar(6, 36)))).toEqual([bar(5, 25), bar(6, 36)]);
  });

  it('is the live bars alone over an empty answer, and the answer alone with none', () => {
    expect(replayLive([], live(bar(2, 22), bar(1, 21)))).toEqual([bar(1, 21), bar(2, 22)]);
    const fetched = [bar(0, 20)];
    expect(replayLive(fetched, new Map())).toEqual(fetched);
  });

  it('copies what it returns: neither the answer nor the live bars change', () => {
    const fetched = [bar(0, 20), bar(1, 21)];
    const corrected = bar(1, 31);
    const newer = bar(2, 22);
    const out = replayLive(fetched, live(corrected, newer));
    for (const candle of out) candle.close = 0;
    expect(fetched).toEqual([bar(0, 20), bar(1, 21)]);
    expect(corrected).toEqual(bar(1, 31));
    expect(newer).toEqual(bar(2, 22));
  });
});
