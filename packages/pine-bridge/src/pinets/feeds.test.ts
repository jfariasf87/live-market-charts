import { BAR_STRIDE, type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import type { SymbolInfo } from '@md/protocol/pine';
import { fc } from '@md/testkit/arbitrary';
import { syntheticBars, toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { decodeBarBlock, FeedStore } from './feeds.ts';

const HOUR_MS = 3_600_000;
const START_MS = 1_700_000_000_000;

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: 'BTC',
  chart: 'standard',
};

function makeCandles(
  count: number,
  startMs = START_MS,
  spacingMs = HOUR_MS,
  unconfirmedLast = false,
): Candle[] {
  return Array.from({ length: count }, (_, i) => ({
    openTime: startMs + i * spacingMs,
    closeTime:
      unconfirmedLast && i === count - 1
        ? UNCONFIRMED_CLOSE_TIME
        : startMs + (i + 1) * spacingMs - 1,
    open: 100 + i,
    high: 105 + i,
    low: 95 + i,
    close: 102 + i,
    volume: 10 + i,
  }));
}

describe('decodeBarBlock', () => {
  it('decodes bars into PineTS Klines with zeroed extra fields and preserves UNCONFIRMED_CLOSE_TIME', () => {
    const candles = makeCandles(3, START_MS, HOUR_MS, true);
    const result = decodeBarBlock(toBarBlock(candles));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toHaveLength(3);
    expect(result.value[0]).toEqual({
      openTime: candles[0]?.openTime,
      closeTime: candles[0]?.closeTime,
      open: 100,
      high: 105,
      low: 95,
      close: 102,
      volume: 10,
      quoteAssetVolume: 0,
      numberOfTrades: 0,
      takerBuyBaseAssetVolume: 0,
      takerBuyQuoteAssetVolume: 0,
      ignore: 0,
    });
    expect(result.value[2]?.closeTime).toBe(UNCONFIRMED_CLOSE_TIME);

    // Infinity closeTime also normalizes to UNCONFIRMED_CLOSE_TIME.
    const block = toBarBlock(makeCandles(1));
    block[1] = Number.POSITIVE_INFINITY;
    const infResult = decodeBarBlock(block);
    expect(infResult.ok).toBe(true);
    if (infResult.ok) {
      expect(infResult.value[0]?.closeTime).toBe(UNCONFIRMED_CLOSE_TIME);
    }
  });

  it('rejects malformed bar blocks with bad_bars fault', () => {
    const short = decodeBarBlock(new Float64Array(BAR_STRIDE - 1));
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.fault.kind).toBe('bad_bars');

    const badOpen = toBarBlock(makeCandles(1));
    badOpen[0] = 1_700_000_000_000.5;
    const badOpenRes = decodeBarBlock(badOpen);
    expect(badOpenRes.ok).toBe(false);
    if (!badOpenRes.ok) expect(badOpenRes.fault.kind).toBe('bad_bars');

    const nanClose = toBarBlock(makeCandles(1));
    nanClose[1] = Number.NaN;
    const nanCloseRes = decodeBarBlock(nanClose);
    expect(nanCloseRes.ok).toBe(false);
    if (!nanCloseRes.ok) expect(nanCloseRes.fault.kind).toBe('bad_bars');
  });
});

describe('FeedStore', () => {
  it('creates, reads, splices, prepends and drops feeds', () => {
    const store = new FeedStore();
    const initial = makeCandles(5, START_MS + 10 * HOUR_MS, HOUR_MS);

    const created = store.create('btc-1h', SYMBOL, toBarBlock(initial), 3_600);
    expect(created).toEqual({ ok: true, value: 5 });

    const fetched = store.get('btc-1h');
    expect(fetched.ok).toBe(true);
    if (!fetched.ok) return;
    expect(fetched.value.symbol).toEqual(SYMBOL);
    expect(fetched.value.barSeconds).toBe(3_600);
    expect(fetched.value.bars).toHaveLength(5);

    // Live tick splice replaces the last bar in place, visible through the existing FeedEntry.
    const tick: Candle = {
      ...(initial[4] as Candle),
      close: 999,
      closeTime: UNCONFIRMED_CLOSE_TIME,
    };
    expect(store.splice('btc-1h', 4, toBarBlock([tick]))).toEqual({ ok: true, value: 5 });
    expect(fetched.value.bars[4]?.close).toBe(999);
    expect(fetched.value.bars[4]?.closeTime).toBe(UNCONFIRMED_CLOSE_TIME);

    // Appending a new bar at from === length.
    const nextBar = makeCandles(1, (initial[4]?.openTime ?? 0) + HOUR_MS, HOUR_MS);
    expect(store.splice('btc-1h', 5, toBarBlock(nextBar))).toEqual({ ok: true, value: 6 });
    expect(fetched.value.bars).toHaveLength(6);

    // Prepending older bars before the first bar.
    const older = makeCandles(3, START_MS + 5 * HOUR_MS, HOUR_MS);
    expect(store.prepend('btc-1h', toBarBlock(older))).toEqual({ ok: true, value: 9 });
    expect(fetched.value.bars).toHaveLength(9);
    expect(fetched.value.bars[0]?.openTime).toBe(older[0]?.openTime);
    expect(fetched.value.bars[3]?.openTime).toBe(initial[0]?.openTime);

    // Dropping removes the feed.
    expect(store.drop('btc-1h')).toEqual({ ok: true, value: undefined });
    const missing = store.get('btc-1h');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.fault.kind).toBe('unknown_feed');
  });

  it('returns unknown_feed for operations on missing feeds', () => {
    const store = new FeedStore();
    const empty = new Float64Array(0);
    for (const res of [
      store.get('nope'),
      store.splice('nope', 0, empty),
      store.prepend('nope', empty),
      store.drop('nope'),
    ]) {
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.fault.kind).toBe('unknown_feed');
    }
  });

  it('rejects out-of-order bars, splice past end, and overlapping prepend without mutating state', () => {
    const store = new FeedStore();
    const bars = makeCandles(4, START_MS + 10 * HOUR_MS, HOUR_MS);
    expect(store.create('f', SYMBOL, toBarBlock(bars)).ok).toBe(true);

    // Out-of-order on create (duplicate openTime and descending openTime) does not clobber 'f'.
    const dup = [bars[0] as Candle, bars[0] as Candle];
    const dupRes = store.create('f', SYMBOL, toBarBlock(dup));
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) expect(dupRes.fault.kind).toBe('bad_bars');

    const desc = [bars[1] as Candle, bars[0] as Candle];
    const descRes = store.create('f', SYMBOL, toBarBlock(desc));
    expect(descRes.ok).toBe(false);
    if (!descRes.ok) expect(descRes.fault.kind).toBe('bad_bars');

    // Splice past end (from > length) and negative/non-integer from.
    for (const badFrom of [5, 100, -1, 1.5]) {
      const res = store.splice('f', badFrom, new Float64Array(0));
      expect(res.ok, `from=${badFrom}`).toBe(false);
      if (!res.ok) expect(res.fault.kind).toBe('bad_bars');
    }

    // Splice whose first bar does not open after bar[from - 1].
    const badSplice = store.splice('f', 2, toBarBlock([bars[1] as Candle]));
    expect(badSplice.ok).toBe(false);
    if (!badSplice.ok) expect(badSplice.fault.kind).toBe('bad_bars');

    // Prepend overlapping the first bar (equal openTime and later openTime).
    const touchOverlap = store.prepend('f', toBarBlock([bars[0] as Candle]));
    expect(touchOverlap.ok).toBe(false);
    if (!touchOverlap.ok) expect(touchOverlap.fault.kind).toBe('bad_bars');

    const pastOverlap = store.prepend('f', toBarBlock([bars[1] as Candle]));
    expect(pastOverlap.ok).toBe(false);
    if (!pastOverlap.ok) expect(pastOverlap.fault.kind).toBe('bad_bars');

    // State was never mutated by any failed operation.
    const entry = store.get('f');
    expect(entry.ok).toBe(true);
    if (entry.ok) {
      expect(entry.value.bars.map((b) => b.openTime)).toEqual(bars.map((b) => b.openTime));
    }
  });

  it('handles synthetic corpus bars and empty splices/prepends', () => {
    const store = new FeedStore();
    const bars = syntheticBars(20, { spacingMs: HOUR_MS });
    expect(store.create('corpus', SYMBOL, toBarBlock(bars))).toEqual({ ok: true, value: 20 });
    expect(store.prepend('corpus', new Float64Array(0))).toEqual({ ok: true, value: 20 });
    expect(store.splice('corpus', 10, new Float64Array(0))).toEqual({ ok: true, value: 10 });
    const entry = store.get('corpus');
    expect(entry.ok).toBe(true);
    if (entry.ok) {
      expect(entry.value.bars).toHaveLength(10);
    }
  });

  it('property: random splices and prepends always keep bars strictly ordered or fail with bad_bars', () => {
    const candleArb = fc.integer({ min: 0, max: 200 }).map(
      (slot): Candle => ({
        openTime: START_MS + slot * HOUR_MS,
        closeTime: START_MS + (slot + 1) * HOUR_MS - 1,
        open: 100 + slot,
        high: 102 + slot,
        low: 98 + slot,
        close: 101 + slot,
        volume: 50,
      }),
    );

    const orderedCandlesArb = fc
      .uniqueArray(fc.integer({ min: 0, max: 200 }), { minLength: 0, maxLength: 10 })
      .map((slots) =>
        slots
          .sort((a, b) => a - b)
          .map(
            (slot): Candle => ({
              openTime: START_MS + slot * HOUR_MS,
              closeTime: START_MS + (slot + 1) * HOUR_MS - 1,
              open: 100 + slot,
              high: 102 + slot,
              low: 98 + slot,
              close: 101 + slot,
              volume: 50,
            }),
          ),
      );

    const anyCandlesArb = fc.oneof(orderedCandlesArb, fc.array(candleArb, { maxLength: 6 }));

    const opArb = fc.oneof(
      fc.record({
        kind: fc.constant('splice' as const),
        from: fc.integer({ min: -2, max: 20 }),
        candles: anyCandlesArb,
      }),
      fc.record({
        kind: fc.constant('prepend' as const),
        candles: anyCandlesArb,
      }),
    );

    fc.assert(
      fc.property(
        orderedCandlesArb,
        fc.array(opArb, { minLength: 1, maxLength: 25 }),
        (init, ops) => {
          const store = new FeedStore();
          const created = store.create('prop', SYMBOL, toBarBlock(init));
          expect(created.ok).toBe(true);

          for (const op of ops) {
            const beforeEntry = store.get('prop');
            expect(beforeEntry.ok).toBe(true);
            if (!beforeEntry.ok) return;
            const snapshotBefore = beforeEntry.value.bars.map((b) => b.openTime);

            const res =
              op.kind === 'splice'
                ? store.splice('prop', op.from, toBarBlock(op.candles))
                : store.prepend('prop', toBarBlock(op.candles));

            const afterEntry = store.get('prop');
            expect(afterEntry.ok).toBe(true);
            if (!afterEntry.ok) return;
            const afterTimes = afterEntry.value.bars.map((b) => b.openTime);

            if (!res.ok) {
              expect(res.fault.kind).toBe('bad_bars');
              expect(afterTimes).toEqual(snapshotBefore);
            } else {
              expect(res.value).toBe(afterTimes.length);
            }

            for (let i = 1; i < afterTimes.length; i += 1) {
              expect(afterTimes[i] ?? 0).toBeGreaterThan(afterTimes[i - 1] ?? 0);
            }
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
