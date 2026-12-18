// Ported from DegenView src/model/portfolio/history.rs (GPL-3.0-only).
// `intradaySnapshots` takes a rate per asset and time here (F-20: the Astra review's third
// finding), where DegenView takes one number: the ported cases pass theirs as a constant function
// (`() => 2.0`), with the same inputs and the same expected values.

import type { Candle, EpochMs } from '@md/protocol/base';
import {
  type PortfolioAsset,
  PortfolioHistory,
  type PortfolioTransaction,
  ValuationSnapshot,
} from '@md/protocol/portfolio';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { divEuclid, remEuclid } from '../../format/index.ts';
import { marketKey } from '../../market/instrument/index.ts';
import {
  emptyLedgerSnapshot,
  type PortfolioLedgerSnapshot,
  type PortfolioSnapshot,
  toProtocolValuationSnapshot,
} from '../types/index.ts';
import {
  buildSnapshots,
  DAY_MS,
  INTRADAY_STEP_MS,
  INTRADAY_WINDOW_MS,
  type IntradayBars,
  intradaySnapshots,
  rebuildStart,
  startOfDay,
  sumIntraday,
  transactionsFingerprint,
} from './index.ts';

function asset(): PortfolioAsset {
  return {
    market: { source: 'binance', symbol: 'BTCUSDT' },
    symbol: 'BTC',
    name: 'Bitcoin',
    quoteCurrency: 'usd',
  };
}

function buy(
  id: number,
  timestamp: EpochMs,
  quantity: number,
  price: number,
  overrides: Partial<PortfolioTransaction> = {},
): PortfolioTransaction {
  return {
    id: String(id),
    revision: 0,
    portfolioId: '1',
    asset: asset(),
    type: 'buy',
    quantity,
    price,
    priceCurrency: 'usd',
    fee: 0,
    feeCurrency: 'usd',
    time: timestamp,
    notes: undefined,
    source: 'manual',
    externalId: undefined,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function bar(openTime: EpochMs, close: number): Candle {
  return {
    openTime,
    closeTime: openTime + DAY_MS - 1,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1.0,
  };
}

function snapshotPoint(timestamp: EpochMs): PortfolioSnapshot {
  return {
    portfolioId: '1',
    time: timestamp,
    value: 1.0,
    netContributions: 1.0,
    realizedPnl: 0.0,
    unrealizedPnl: 0.0,
    complete: true,
  };
}

/** New York in 2024: 5 hours behind, 4 hours from 2 am on day 10 (07:00 UTC). */
function springForward(ms: EpochMs): number {
  return ms < 10 * DAY_MS + 7 * 3_600_000 ? -5 * 3_600 : -4 * 3_600;
}

/** Fall back: 4 hours behind, 5 hours from 2 am on day 10 (06:00 UTC). */
function fallBack(ms: EpochMs): number {
  return ms < 10 * DAY_MS + 6 * 3_600_000 ? -4 * 3_600 : -5 * 3_600;
}

describe('portfolio history (DegenView history.rs)', () => {
  it('start_of_day_follows_the_offset', () => {
    // 2024-01-02 01:00 UTC is still Jan 1 in UTC-5, whose midnight is 05:00 UTC.
    const ms = 1_704_157_200_000;
    expect(startOfDay(ms, 0)).toBe(1_704_153_600_000);
    expect(startOfDay(ms, -5 * 3_600)).toBe(1_704_085_200_000);
  });

  it('rebuild_starts_where_the_history_is_missing', () => {
    const day = (n: number) => n * DAY_MS;
    let ledger: PortfolioLedgerSnapshot = {
      ...emptyLedgerSnapshot(),
      transactions: [buy(1, day(10) + 5_000, 1.0, 10.0)],
    };
    const now = day(20) + 7 * 3_600_000;

    // Nothing stored yet: the first transaction's day.
    expect(rebuildStart('1', ledger, now, 0)).toBe(day(10));
    // Another portfolio has no transactions at all.
    expect(rebuildStart('2', ledger, now, 0)).toBeUndefined();

    // Stored through day 15: the day after.
    ledger = {
      ...ledger,
      historicalSnapshots: [snapshotPoint(day(15))],
    };
    expect(rebuildStart('1', ledger, now, 0)).toBe(day(16));

    // Stored through today: nothing to do.
    ledger = {
      ...ledger,
      historicalSnapshots: [...ledger.historicalSnapshots, snapshotPoint(day(20))],
    };
    expect(rebuildStart('1', ledger, now, 0)).toBeUndefined();

    // An edit invalidates from its day, never past today.
    ledger = {
      ...ledger,
      invalidatedAfter: { '1': day(12) + 9_999 },
    };
    expect(rebuildStart('1', ledger, now, 0)).toBe(day(12));
    ledger = {
      ...ledger,
      invalidatedAfter: { '1': day(40) },
    };
    expect(rebuildStart('1', ledger, now, 0)).toBe(day(20));
  });

  it('snapshots_keep_the_realized_pnl_of_a_closed_position', () => {
    const day = (n: number) => n * DAY_MS;
    const sell = buy(2, day(3) + 1_000, 1.0, 15.0, { type: 'sell' });
    const transactions = [buy(1, day(1) + 1_000, 1.0, 10.0), sell];
    const bars = new Map<string, Candle[]>([
      ['BINANCE:BTCUSDT', [1, 2, 3, 4, 5, 6].map((n) => bar(day(n), 15.0))],
    ]);
    const points = buildSnapshots('1', transactions, [asset()], bars, day(1), day(6), 0);
    // Closed on day 3: nothing held, but the 5 earned stays in every later point.
    expect(points[3]?.value).toBe(0.0);
    expect(points[3]?.realizedPnl).toBe(5.0);
    expect(points[5]?.realizedPnl).toBe(5.0);
    expect(points[1]?.realizedPnl).toBe(0.0);
  });

  it('daily_snapshots_price_holdings_from_the_last_finished_bar', () => {
    const day = (n: number) => n * DAY_MS;
    const transactions = [buy(1, day(2) + 1_000, 2.0, 10.0)];
    const bars = new Map<string, Candle[]>([
      ['BINANCE:BTCUSDT', [bar(day(1), 10.0), bar(day(3), 12.0), bar(day(4), 15.0)]],
    ]);
    const points = buildSnapshots('1', transactions, [asset()], bars, day(1), day(9), 0);
    expect(points).toHaveLength(9);

    // Day 1: not bought yet, and no bar has finished.
    expect(points[0]?.value).toBe(0.0);
    expect(points[0]?.netContributions).toBe(0.0);
    // Day 2 midnight is before the purchase. Day 3 midnight holds 2 BTC at the close of
    // the day-1 bar, the last one to have finished (day 2 has no bar).
    expect(points[1]?.value).toBe(0.0);
    expect(points[2]?.value).toBe(20.0);
    expect(points[2]?.netContributions).toBe(20.0);
    expect(points[2]?.complete).toBe(true);
    expect(points[2]?.unrealizedPnl).toBe(0.0);
    // Day 4 midnight sees the day-3 close, day 5 the day-4 close, and that bar prices the
    // days after it until it is more than 3 days old.
    expect(points[3]?.value).toBe(24.0);
    expect(points[4]?.value).toBe(30.0);
    expect(points[7]?.value).toBe(30.0);
    expect(points[8]?.value).toBe(0.0);
    expect(points[8]?.complete).toBe(false);
  });

  it('a_point_never_uses_a_candle_that_is_still_forming', () => {
    const day = (n: number) => n * DAY_MS;
    // Bought during day 3, whose own candle closes at 50 after the buy at 10.
    const transactions = [buy(1, day(3) + 3_600_000, 1.0, 10.0)];
    const bars = new Map<string, Candle[]>([
      ['BINANCE:BTCUSDT', [bar(day(2), 10.0), bar(day(3), 50.0)]],
    ]);
    const points = buildSnapshots('1', transactions, [asset()], bars, day(3), day(5), 0);
    // Midnight of day 3: nothing held yet, however the day ended.
    expect(points[0]?.value).toBe(0.0);
    // Midnight of day 4 holds it, priced at day 3's finished close, and counts its cost.
    expect(points[1]?.value).toBe(50.0);
    expect(points[1]?.netContributions).toBe(10.0);
    expect(points[1]?.unrealizedPnl).toBe(40.0);
  });

  it('a_daylight_saving_day_is_23_hours_between_two_midnights', () => {
    const day = (n: number) => n * DAY_MS;
    const points = buildSnapshots('1', [], [], new Map(), day(8), day(13), springForward);
    const gaps: number[] = [];
    for (let i = 1; i < points.length; i += 1) {
      const prev = points[i - 1];
      const curr = points[i];
      if (prev !== undefined && curr !== undefined) {
        gaps.push((curr.time - prev.time) / 3_600_000);
      }
    }
    expect(gaps).toContain(23);
    expect(gaps.every((gap) => gap === 24 || gap === 23)).toBe(true);
    // Every point is a local midnight in the offset of its own day.
    for (const point of points) {
      const local = point.time + springForward(point.time) * 1_000;
      expect(remEuclid(local, DAY_MS)).toBe(0);
    }
  });

  it('rebuild_start_steps_over_a_daylight_saving_day', () => {
    const day = (n: number) => n * DAY_MS;
    // Stored through the midnight before the 23-hour day.
    const before = startOfDay(day(10) + 12 * 3_600_000, springForward);
    const ledger: PortfolioLedgerSnapshot = {
      ...emptyLedgerSnapshot(),
      transactions: [buy(1, day(5), 1.0, 10.0)],
      historicalSnapshots: [snapshotPoint(before)],
    };
    const now = day(14);
    const next = rebuildStart('1', ledger, now, springForward);
    expect(next).toBeDefined();
    if (next !== undefined) {
      expect(next - before).toBe(23 * 3_600_000);
    }
  });

  it('fingerprints_change_with_an_edit_but_not_with_order', () => {
    const a = buy(1, 100, 1.0, 10.0);
    const b = buy(2, 200, 2.0, 11.0);
    const both = transactionsFingerprint([a, b]);
    expect(both).toBe(transactionsFingerprint([b, a]));
    const edited = { ...a, quantity: 1.5 };
    expect(transactionsFingerprint([edited, b])).not.toBe(both);
    expect(transactionsFingerprint([a])).not.toBe(both);
  });

  it('intraday_slots_use_the_last_finished_candle', () => {
    const step = INTRADAY_STEP_MS;
    const now = 100 * DAY_MS + 3 * step + 1_234;
    const transactions = [buy(1, now - 2 * DAY_MS, 2.0, 10.0)];
    // 15-minute candles over the last day, closing at their index.
    const span = 15 * 60 * 1_000;
    const firstOpen = Math.trunc((now - INTRADAY_WINDOW_MS) / span) * span - span;
    const candles: Candle[] = Array.from({ length: 120 }, (_, index) => ({
      openTime: firstOpen + index * span,
      closeTime: firstOpen + (index + 1) * span - 1,
      open: 0.0,
      high: 0.0,
      low: 0.0,
      close: index,
      volume: 0.0,
    }));
    const bars = new Map<string, IntradayBars>([
      ['BINANCE:BTCUSDT', { bars: candles, spanMs: span }],
    ]);
    const points = intradaySnapshots(transactions, '1', bars, () => 2.0, now);
    expect(points).toHaveLength(INTRADAY_WINDOW_MS / step + 1);
    const last = points[points.length - 1];
    expect(last).toBeDefined();
    if (last !== undefined) {
      expect(last.time).toBe(divEuclid(now, step) * step);
      // The candle that opens at slot - span has just finished: close × quantity × rate.
      const finished = [...candles].reverse().find((c) => c.openTime + span <= last.time);
      expect(finished).toBeDefined();
      if (finished !== undefined) {
        expect(last.value).toBe(finished.close * 2.0 * 2.0);
      }
    }
    for (let i = 1; i < points.length; i += 1) {
      const prev = points[i - 1];
      const curr = points[i];
      if (prev !== undefined && curr !== undefined) {
        expect(prev.time).toBeLessThan(curr.time);
      }
    }
  });

  it('intraday_skips_slots_before_the_first_transaction_and_sums_series', () => {
    const now = 50 * DAY_MS;
    const transactions = [buy(1, now - 3_600_000, 1.0, 10.0)];
    const points = intradaySnapshots(transactions, '1', new Map(), () => 1.0, now);
    expect(points.length).toBeGreaterThan(0);
    expect(points.length).toBeLessThanOrEqual(3);
    expect(points.every((point) => !point.complete)).toBe(true);

    const a = [snapshotPoint(1), snapshotPoint(2)];
    const b = [snapshotPoint(2), snapshotPoint(3)];
    const sum = sumIntraday([a, b]);
    expect(sum.map((point) => point.time)).toEqual([1, 2, 3]);
    expect(sum[1]?.value).toBe(2.0);
  });
});

describe('portfolio history edge cases and protocol compatibility', () => {
  it('handles fall-back 25-hour DST days, unsorted daily bars and invalid ledgers', () => {
    const day = (n: number) => n * DAY_MS;
    const dstPoints = buildSnapshots('1', [], [], {}, day(8), day(13), fallBack);
    const gaps: number[] = [];
    for (let i = 1; i < dstPoints.length; i += 1) {
      const prev = dstPoints[i - 1];
      const curr = dstPoints[i];
      if (prev !== undefined && curr !== undefined) {
        gaps.push((curr.time - prev.time) / 3_600_000);
      }
    }
    expect(gaps).toContain(25);
    expect(gaps.every((gap) => gap === 24 || gap === 25)).toBe(true);

    // Unsorted bars passed as a plain object still price identically to sorted bars.
    const txs = [buy(1, day(1) + 1_000, 1.0, 10.0)];
    const unsorted = {
      'BINANCE:BTCUSDT': [bar(day(3), 30.0), bar(day(1), 10.0), bar(day(2), 20.0)],
    };
    const priced = buildSnapshots('1', txs, [asset()], unsorted, day(2), day(4), 0);
    expect(priced.map((p) => p.value)).toEqual([10.0, 20.0, 30.0]);

    // An invalid ledger (oversold) produces incomplete zero-valued snapshots rather than throwing.
    const oversold = [buy(1, day(1), 2.0, 10.0, { type: 'sell' })];
    const invalid = buildSnapshots('1', oversold, [asset()], unsorted, day(2), day(2), 0);
    expect(invalid[0]?.complete).toBe(false);
    expect(invalid[0]?.value).toBe(0.0);

    // Empty transactions produce an empty intraday series.
    expect(intradaySnapshots([], '1', {}, () => 1.0, 50 * DAY_MS)).toEqual([]);

    // Output converts cleanly into the protocol's PortfolioHistory and ValuationSnapshot schemas.
    const wire = {
      currency: 'usd' as const,
      range: '1m' as const,
      points: priced.map(toProtocolValuationSnapshot),
      rebuilding: false,
    };
    expect(PortfolioHistory.parse(wire)).toEqual(wire);
    for (const point of sumIntraday([priced])) {
      expect(ValuationSnapshot.parse(point)).toEqual(point);
    }
  });

  it('fingerprints distinguish price undefined vs zero, every hashed field, and duplicates', () => {
    const base = buy(1, 100, 1.0, 0.0, { type: 'airdrop' });
    const unpriced = { ...base, price: undefined };
    expect(transactionsFingerprint([base])).not.toBe(transactionsFingerprint([unpriced]));
    expect(transactionsFingerprint([base])).not.toBe(
      transactionsFingerprint([{ ...base, fee: 1.0 }]),
    );
    expect(transactionsFingerprint([base])).not.toBe(
      transactionsFingerprint([{ ...base, updatedAt: 1 }]),
    );
    // Two identical transactions must not cancel out to the empty fingerprint.
    expect(transactionsFingerprint([base, base])).not.toBe(transactionsFingerprint([]));
  });
});

describe('portfolio history properties', () => {
  it('transactionsFingerprint is invariant to order and sensitive to quantity edits', () => {
    const txArb = fc.record({
      id: fc.integer({ min: 1, max: 1_000 }),
      time: fc.integer({ min: 0, max: 100 }).map((d) => d * DAY_MS),
      quantity: fc.integer({ min: 1, max: 10_000 }).map((n) => n / 100),
      price: fc.integer({ min: 0, max: 100_000 }).map((n) => n / 100),
      fee: fc.integer({ min: 0, max: 500 }).map((n) => n / 100),
    });
    fc.assert(
      fc.property(fc.array(txArb, { minLength: 1, maxLength: 12 }), (specs) => {
        const list = specs.map((s) => buy(s.id, s.time, s.quantity, s.price, { fee: s.fee }));
        const reversed = [...list].reverse();
        const fp = transactionsFingerprint(list);
        expect(transactionsFingerprint(reversed)).toBe(fp);

        const first = list[0];
        if (first !== undefined) {
          const edited = [{ ...first, quantity: first.quantity + 0.01 }, ...list.slice(1)];
          expect(transactionsFingerprint(edited)).not.toBe(fp);
        }
      }),
      { numRuns: 100, seed: 0x4331_3062 },
    );
  });

  it('daily snapshots never look ahead at unfinished candles and stay in strict time order', () => {
    const pricesArb = fc.array(
      fc.integer({ min: 1, max: 10_000 }).map((n) => n / 100),
      { minLength: 8, maxLength: 8 },
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 1, max: 500 }).map((n) => n / 100),
        pricesArb,
        fc.integer({ min: 1, max: 10_000 }).map((n) => n / 100),
        (buyDay, qty, prices, shockedClose) => {
          const day = (n: number) => n * DAY_MS;
          const txs = [buy(1, day(buyDay) + 1_000, qty, 10.0)];
          const bars = prices.map((close, idx) => bar(day(idx + 1), close));
          const points = buildSnapshots(
            '1',
            txs,
            [asset()],
            { 'BINANCE:BTCUSDT': bars },
            day(1),
            day(8),
            0,
          );

          // Strict ascending local midnights.
          for (let i = 1; i < points.length; i += 1) {
            const prev = points[i - 1];
            const curr = points[i];
            if (prev !== undefined && curr !== undefined) {
              expect(curr.time).toBeGreaterThan(prev.time);
            }
          }

          // Mutating the candle for day 6 (which finishes at day 7 midnight) must never
          // alter any snapshot at or before day 6 midnight.
          const mutatedBars = bars.map((b) =>
            b.openTime === day(6) ? bar(day(6), shockedClose) : b,
          );
          const mutatedPoints = buildSnapshots(
            '1',
            txs,
            [asset()],
            { 'BINANCE:BTCUSDT': mutatedBars },
            day(1),
            day(8),
            0,
          );
          for (let i = 0; i < 6; i += 1) {
            expect(mutatedPoints[i]).toEqual(points[i]);
          }
        },
      ),
      { numRuns: 100, seed: 0x4331_3063 },
    );
  });

  it('sumIntraday is commutative, strictly ordered and additive at shared timestamps', () => {
    const pointArb = fc.record({
      time: fc.integer({ min: 0, max: 10 }).map((t) => t * INTRADAY_STEP_MS),
      value: fc.integer({ min: 0, max: 10_000 }),
      netContributions: fc.integer({ min: -5_000, max: 10_000 }),
      realizedPnl: fc.integer({ min: -5_000, max: 5_000 }),
      unrealizedPnl: fc.integer({ min: -5_000, max: 5_000 }),
      complete: fc.boolean(),
    });
    fc.assert(
      fc.property(
        fc.uniqueArray(pointArb, { selector: (p) => p.time, maxLength: 6 }),
        fc.uniqueArray(pointArb, { selector: (p) => p.time, maxLength: 6 }),
        (a, b) => {
          const ab = sumIntraday([a, b]);
          const ba = sumIntraday([b, a]);
          expect(ab).toEqual(ba);
          for (let i = 1; i < ab.length; i += 1) {
            const prev = ab[i - 1];
            const curr = ab[i];
            if (prev !== undefined && curr !== undefined) {
              expect(curr.time).toBeGreaterThan(prev.time);
            }
          }
          const totalInput =
            a.reduce((s, p) => s + p.value, 0) + b.reduce((s, p) => s + p.value, 0);
          const totalSum = ab.reduce((s, p) => s + p.value, 0);
          expect(totalSum).toBe(totalInput);
        },
      ),
      { numRuns: 100, seed: 0x4331_3064 },
    );
  });
});

describe('the Astra review, finding 3: each asset’s close in the reporting currency at its slot', () => {
  const step = INTRADAY_STEP_MS;
  const span = 15 * 60 * 1_000;
  const now = 100 * DAY_MS + 6 * step;
  const ETHER: PortfolioAsset = {
    market: { source: 'kraken', symbol: 'ETHEUR' },
    symbol: 'ETH/EUR',
    name: 'Ether',
    quoteCurrency: 'eur',
  };

  /** 15-minute candles of the last day and a half up to `until`, all closing at `close`. */
  function quarters(close: number, until: EpochMs): IntradayBars {
    const first = now - INTRADAY_WINDOW_MS - DAY_MS / 2;
    const count = Math.floor((until - first) / span);
    const bars = Array.from({ length: count }, (_, index) => ({
      openTime: first + index * span,
      closeTime: first + (index + 1) * span - 1,
      open: close,
      high: close,
      low: close,
      close,
      volume: 1,
    }));
    return { bars, spanMs: span };
  }

  const holdings = [
    buy(1, now - 2 * DAY_MS, 1, 100),
    buy(2, now - 2 * DAY_MS, 2, 50, { asset: ETHER }),
  ];

  it('converts each market’s close by its own quote currency’s rate, at the slot’s time', () => {
    // The euro moves from 1.25 to 1.5 dollars at midnight; the ether market stopped trading three
    // hours before, so its last close is valued at the rate of each slot after it.
    const midnight = 100 * DAY_MS;
    const rate = (held: PortfolioAsset, at: EpochMs) =>
      held.quoteCurrency === 'usd' ? 1 : at < midnight ? 1.25 : 1.5;
    const bars = new Map([
      ['BINANCE:BTCUSDT', quarters(100, now)],
      [marketKey(ETHER.market), quarters(80, midnight - 3 * 3_600_000)],
    ]);
    const points = intradaySnapshots(holdings, '1', bars, rate, now);
    expect(points).toHaveLength(INTRADAY_WINDOW_MS / step + 1);
    for (const point of points) {
      expect(point.value, String(point.time)).toBe(
        100 + 2 * 80 * (point.time < midnight ? 1.25 : 1.5),
      );
      expect(point.complete).toBe(true);
    }
  });

  it('leaves an asset unpriced, and the point incomplete, where its rate is not known', () => {
    const known = 100 * DAY_MS - 3 * step;
    const rate = (held: PortfolioAsset, at: EpochMs) =>
      held.quoteCurrency === 'usd' ? 1 : at < known ? 1.25 : undefined;
    const bars = new Map([
      ['BINANCE:BTCUSDT', quarters(100, now)],
      [marketKey(ETHER.market), quarters(80, now)],
    ]);
    const points = intradaySnapshots(holdings, '1', bars, rate, now);
    for (const point of points) {
      const priced = point.time < known;
      expect([point.value, point.complete], String(point.time)).toEqual(
        priced ? [100 + 2 * 80 * 1.25, true] : [100, false],
      );
    }
  });
});
