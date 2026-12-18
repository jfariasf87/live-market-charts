// Ported from DegenView src/model/portfolio/statistics.rs (GPL-3.0-only).

import type { EpochMs } from '@md/protocol/base';
import {
  type AssetResult,
  type PortfolioAsset,
  type PortfolioClosedPosition,
  type PortfolioHistoryRange,
  type PortfolioHolding,
  PortfolioStatistics,
  type PortfolioTransaction,
  type ValuationSnapshot,
  ValueChange,
} from '@md/protocol/portfolio';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { marketKey } from '../../market/instrument/index.ts';
import type { PortfolioSnapshot } from '../types/index.ts';
import {
  DEFAULT_HISTORY_RANGE,
  filterHistoryRange,
  historyRangePeriodName,
  historyRangeTitle,
  periodChange,
  pnlBars,
  portfolioStatistics,
  portfolioStatisticsWithClosed,
  totalPnl,
  valueChange,
} from './index.ts';

function asset(ticker: string): PortfolioAsset {
  return {
    market: { source: 'binance', symbol: ticker },
    symbol: `${ticker}/USDT`,
    name: ticker,
    quoteCurrency: 'usd',
  };
}

function holding(
  ticker: string,
  qty: number,
  cost: number,
  price: number | undefined,
  previous: number | undefined,
): PortfolioHolding {
  const value = price !== undefined ? price * qty : undefined;
  return {
    asset: asset(ticker),
    quantity: qty,
    costBasis: cost,
    averageCost: cost / qty,
    realizedPnl: 0.0,
    price,
    previousDayPrice: previous,
    value,
    unrealizedPnl: value !== undefined ? value - cost : undefined,
    allocation: 0.0,
    priceStale: false,
  };
}

function snapshot(timestamp: EpochMs, value: number, contributions: number): PortfolioSnapshot {
  return {
    portfolioId: '1',
    time: timestamp,
    value,
    netContributions: contributions,
    realizedPnl: 0.0,
    unrealizedPnl: 0.0,
    complete: true,
  };
}

describe('portfolio statistics (DegenView statistics.rs)', () => {
  it('closed_positions_count_towards_realized_pnl_and_the_win_rate', () => {
    const open = [holding('A', 1.0, 100.0, 110.0, undefined)];
    const closed: PortfolioClosedPosition[] = [
      { asset: asset('B'), realizedPnl: 50.0 },
      { asset: asset('C'), realizedPnl: -20.0 },
    ];
    const stats = portfolioStatisticsWithClosed('usd', open, closed, [], []);
    expect(stats.realizedPnl).toBe(30.0);
    expect(stats.unrealizedPnl).toBe(10.0);
    expect(totalPnl(stats)).toBe(40.0);
    expect([stats.winners, stats.losers]).toEqual([2, 1]);
    expect(stats.assetResults).toHaveLength(3);
    // A closed position has no cost basis, so it is not ranked by percentage.
    expect(stats.best ? marketKey(stats.best.asset.market) : undefined).toBe('BINANCE:AUSDT');
    // `assetCount` is what is held.
    expect(stats.assetCount).toBe(1);
  });

  it('value_changes_report_amount_and_percent', () => {
    const up = valueChange(100.0, 110.0);
    expect([up.amount, up.percentage]).toEqual([10.0, 0.1]);
    const down = valueChange(200.0, 150.0);
    expect(down.percentage).toBe(-0.25);
    const fromZero = valueChange(0.0, 5.0);
    expect(fromZero.percentage).toBeUndefined();
  });

  it('a_deposit_is_not_a_gain', () => {
    // Worth $1,000 with $1,000 in; later worth $2,100 after another $1,000 went in.
    const history = [snapshot(0, 1_000.0, 1_000.0), snapshot(10, 2_000.0, 2_000.0)];
    const change = periodChange(history, 2_100.0, 2_000.0);
    expect(change).toBeDefined();
    if (change !== undefined) {
      expect(Math.abs(change.profit - 100.0)).toBeLessThan(1e-9);
      // Capital in play: the $1,000 at the start plus the $1,000 deposited since.
      expect(change.percentage).toBeDefined();
      if (change.percentage !== undefined) {
        expect(Math.abs(change.percentage - 0.05)).toBeLessThan(1e-9);
      }
    }
  });

  it('a_withdrawal_is_not_a_loss_and_an_empty_range_has_no_change', () => {
    const history = [snapshot(0, 2_000.0, 1_000.0), snapshot(10, 1_500.0, 500.0)];
    const change = periodChange(history, 1_500.0, 500.0);
    expect(change).toBeDefined();
    if (change !== undefined) {
      // P&L went from 1,000 to 1,000: nothing gained or lost despite value falling.
      expect(Math.abs(change.profit)).toBeLessThan(1e-9);
    }
    expect(periodChange([], 100.0, 0.0)).toBeUndefined();
  });

  it('money_moved_after_the_last_point_is_not_profit_or_loss', () => {
    // The last stored point is worth 1,000 with 1,000 in.
    const history = [snapshot(0, 1_000.0, 1_000.0), snapshot(10, 1_000.0, 1_000.0)];
    // A 500 buy since then: worth 1,500 with 1,500 in.
    const bought = periodChange(history, 1_500.0, 1_500.0);
    expect(bought).toBeDefined();
    if (bought !== undefined) {
      expect(Math.abs(bought.profit)).toBeLessThan(1e-9);
    }
    // A 400 withdrawal since then: worth 600 with 600 in.
    const sold = periodChange(history, 600.0, 600.0);
    expect(sold).toBeDefined();
    if (sold !== undefined) {
      expect(Math.abs(sold.profit)).toBeLessThan(1e-9);
    }
    // A gain on top of the new money still shows.
    const gained = periodChange(history, 1_600.0, 1_500.0);
    expect(gained).toBeDefined();
    if (gained !== undefined) {
      expect(Math.abs(gained.profit - 100.0)).toBeLessThan(1e-9);
    }
  });

  it('a_range_that_started_empty_has_no_percentage', () => {
    const history = [snapshot(0, 0.0, 0.0)];
    const change = periodChange(history, 0.0, 0.0);
    expect(change).toBeDefined();
    expect(change?.percentage).toBeUndefined();
  });

  it('history_ranges_cut_off_older_snapshots', () => {
    const day = 86_400_000;
    const now = 400 * day;
    const history = [0, 100, 369, 390, 399].map((d) => snapshot(d * day, 1.0, 0.0));
    const count = (range: PortfolioHistoryRange) => filterHistoryRange(range, history, now).length;
    expect(count('1d')).toBe(1);
    expect(count('1w')).toBe(1);
    expect(count('1m')).toBe(3);
    expect(count('1y')).toBe(4);
    expect(count('all')).toBe(5);
    expect(DEFAULT_HISTORY_RANGE).toBe('1m');
    expect(historyRangePeriodName('1m')).toBe('30 days');
    expect(historyRangeTitle('all')).toBe('ALL');
  });

  it('totals_percentages_and_the_day_change_come_from_the_holdings', () => {
    const holdings = [
      holding('BTC', 1.0, 100.0, 150.0, 140.0),
      holding('ETH', 2.0, 100.0, 40.0, 50.0),
      holding('DOGE', 10.0, 20.0, undefined, undefined),
    ];
    const stats = portfolioStatistics('usd', holdings, [], []);
    expect(stats.totalValue).toBe(230.0);
    expect(stats.costBasis).toBe(220.0);
    expect(stats.unrealizedPnl).toBe(30.0);
    // Percent is over the cost of the priced assets only (200), not the unpriced one.
    expect(stats.unrealizedPercent).toBe(0.15);
    // Day change: now 150 + 80 = 230 against 140 + 100 = 240.
    expect(stats.dayChange).toBeDefined();
    if (stats.dayChange !== undefined) {
      expect(stats.dayChange.amount).toBe(-10.0);
      expect(stats.dayChange.percentage).toBeDefined();
      if (stats.dayChange.percentage !== undefined) {
        expect(Math.abs(stats.dayChange.percentage + 10.0 / 240.0)).toBeLessThan(1e-12);
      }
    }
    expect(stats.assetCount).toBe(3);
    expect([stats.winners, stats.losers]).toEqual([1, 1]);
    expect(totalPnl(stats)).toBe(30.0);
  });

  it('best_and_worst_are_by_percentage_and_results_by_amount', () => {
    const holdings = [
      holding('A', 1.0, 10.0, 30.0, undefined), // +200 %, +20
      holding('B', 1.0, 1_000.0, 1_100.0, undefined), // +10 %, +100
      holding('C', 1.0, 100.0, 50.0, undefined), // -50 %, -50
      holding('D', 1.0, 10.0, undefined, undefined), // unpriced
    ];
    const stats = portfolioStatistics('usd', holdings, [], []);
    expect(stats.best ? marketKey(stats.best.asset.market) : undefined).toBe('BINANCE:AUSDT');
    expect(stats.worst ? marketKey(stats.worst.asset.market) : undefined).toBe('BINANCE:CUSDT');
    const order = stats.assetResults.map((r) => marketKey(r.asset.market));
    expect(order).toEqual(['BINANCE:BUSDT', 'BINANCE:AUSDT', 'BINANCE:CUSDT']);
  });

  it('nothing_priced_leaves_the_derived_figures_empty', () => {
    const stats = portfolioStatistics(
      'usd',
      [holding('X', 1.0, 5.0, undefined, undefined)],
      [],
      [],
    );
    expect(stats.unrealizedPercent).toBeUndefined();
    expect(stats.dayChange).toBeUndefined();
    expect(stats.best).toBeUndefined();
    expect(stats.worst).toBeUndefined();
    expect(stats.assetResults).toEqual([]);
    const empty = portfolioStatistics('usd', [], [], []);
    expect(empty.totalValue).toBe(0.0);
    expect(empty.assetCount).toBe(0);
  });

  it('history_extremes_and_activity_counts', () => {
    const history = [snapshot(1, 50.0, 0.0), snapshot(2, 90.0, 0.0), snapshot(3, 10.0, 0.0)];
    const stats = portfolioStatistics('usd', [], history, []);
    expect(stats.high).toEqual({ value: 90.0, time: 2 });
    expect(stats.low).toEqual({ value: 10.0, time: 3 });
    expect(portfolioStatistics('usd', [], [], []).high).toBeUndefined();
  });

  it('days_before_the_first_purchase_are_not_the_low', () => {
    const history = [
      snapshot(1, 0.0, 0.0),
      snapshot(2, 0.0, 0.0),
      snapshot(3, 40.0, 40.0),
      snapshot(4, 55.0, 40.0),
    ];
    const stats = portfolioStatistics('usd', [], history, []);
    expect(stats.low?.value).toBe(40.0);
    // A portfolio that really fell to nothing after funding still reports it.
    const wiped = [snapshot(1, 40.0, 40.0), snapshot(2, 0.0, 40.0)];
    const wipedStats = portfolioStatistics('usd', [], wiped, []);
    expect(wipedStats.low?.value).toBe(0.0);
  });

  it('bars_grow_either_side_of_a_shared_zero_line', () => {
    const result = (pnl: number): AssetResult => ({
      asset: asset('X'),
      totalPnl: pnl,
    });
    const { bars, zero } = pnlBars([result(75.0), result(-25.0), result(0.0)]);
    // Reach: 25 left, 75 right, span 100: zero at 25 %.
    expect(Math.abs(zero - 0.25)).toBeLessThan(1e-12);
    expect(bars[0]?.isGain).toBe(true);
    expect(Math.abs((bars[0]?.start ?? -1) - 0.25)).toBeLessThan(1e-12);
    expect(Math.abs((bars[0]?.length ?? -1) - 0.75)).toBeLessThan(1e-12);
    expect(bars[1]?.isGain).toBe(false);
    expect(Math.abs(bars[1]?.start ?? -1)).toBeLessThan(1e-12);
    expect(Math.abs((bars[1]?.length ?? -1) - 0.25)).toBeLessThan(1e-12);
    expect(bars[2]?.isGain).toBe(true);
    expect(bars[2]?.length).toBe(0.0);

    const empty = pnlBars([]);
    expect(empty.bars).toEqual([]);
    expect(empty.zero).toBe(0.0);

    // All losses: zero sits at the far right.
    const allLosses = pnlBars([result(-10.0)]);
    expect(Math.abs(allLosses.zero - 1.0)).toBeLessThan(1e-12);
  });
});

describe('portfolio statistics activity counts and protocol compatibility', () => {
  it('tallies buys, sells, earliest timestamp, fees and validates against protocol schemas', () => {
    const makeTx = (
      id: string,
      type: PortfolioTransaction['type'],
      time: EpochMs,
      fee: number,
    ): PortfolioTransaction => ({
      id,
      revision: 0,
      portfolioId: 'pf_1',
      asset: asset('BTC'),
      type,
      quantity: 1,
      price: type === 'buy' || type === 'sell' ? 100 : undefined,
      priceCurrency: 'usd',
      fee,
      feeCurrency: 'usd',
      time,
      source: 'manual',
      createdAt: time,
      updatedAt: time,
    });
    const txs = [
      makeTx('t2', 'sell', 2_000, 1.5),
      makeTx('t1', 'buy', 1_000, 2.25),
      makeTx('t3', 'reward', 1_500, 0),
    ];
    const stats = portfolioStatisticsWithClosed(
      'eur',
      [holding('BTC', 1, 100, 120, 110)],
      [{ asset: asset('ETH'), realizedPnl: -15 }],
      [snapshot(1_000, 100, 100), snapshot(2_000, 120, 100)],
      txs,
    );
    expect(stats.transactionCount).toBe(3);
    expect(stats.buyCount).toBe(1);
    expect(stats.sellCount).toBe(1);
    expect(stats.firstTransactionAt).toBe(1_000);
    expect(stats.feesPaid).toBe(3.75);
    expect(PortfolioStatistics.strict().parse(stats)).toEqual(stats);
    expect(ValueChange.strict().parse(valueChange(0, 10))).toEqual({ amount: 10 });
  });
});

describe('portfolio statistics properties', () => {
  it('pnlBars stays within [0, 1] and fills the full track whenever any P&L is non-zero', () => {
    const pnlArb = fc.array(
      fc.integer({ min: -100_000, max: 100_000 }).map((n) => n / 100),
      { maxLength: 20 },
    );
    fc.assert(
      fc.property(pnlArb, (pnls) => {
        const results: AssetResult[] = pnls.map((pnl, i) => ({
          asset: asset(`A${i}`),
          totalPnl: pnl,
        }));
        const { bars, zero } = pnlBars(results);
        expect(bars).toHaveLength(results.length);
        expect(zero).toBeGreaterThanOrEqual(0);
        expect(zero).toBeLessThanOrEqual(1);
        for (let i = 0; i < bars.length; i += 1) {
          const bar = bars[i];
          const pnl = pnls[i];
          if (bar === undefined || pnl === undefined) continue;
          expect(bar.start).toBeGreaterThanOrEqual(-1e-12);
          expect(bar.length).toBeGreaterThanOrEqual(0);
          expect(bar.start + bar.length).toBeLessThanOrEqual(1 + 1e-12);
          if (pnl >= 0) {
            expect(bar.isGain).toBe(true);
            expect(Math.abs(bar.start - zero)).toBeLessThan(1e-12);
          } else {
            expect(bar.isGain).toBe(false);
            expect(Math.abs(bar.start + bar.length - zero)).toBeLessThan(1e-12);
          }
        }
        const hasLoss = pnls.some((p) => p < 0);
        const hasGain = pnls.some((p) => p > 0);
        if (hasLoss) {
          const minStart = Math.min(...bars.map((b) => b.start));
          expect(Math.abs(minStart)).toBeLessThan(1e-12);
        }
        if (hasGain) {
          const maxEnd = Math.max(...bars.map((b) => b.start + b.length));
          expect(Math.abs(maxEnd - 1)).toBeLessThan(1e-12);
        }
      }),
      { numRuns: 100, seed: 0x4331_3065 },
    );
  });

  it('periodChange profit is invariant to a pure deposit or withdrawal at the end', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: -50_000, max: 50_000 }),
        (v0, c0, v1, c1, cashFlow) => {
          const history: ValuationSnapshot[] = [snapshot(0, v0, c0)];
          const before = periodChange(history, v1, c1);
          const after = periodChange(history, v1 + cashFlow, c1 + cashFlow);
          expect(before).toBeDefined();
          expect(after).toBeDefined();
          if (before !== undefined && after !== undefined) {
            expect(after.profit).toBe(before.profit);
          }
        },
      ),
      { numRuns: 100, seed: 0x4331_3066 },
    );
  });

  it('portfolioStatistics invariants hold and output validates strictly under the protocol schema', () => {
    const holdingArb = fc.record({
      qty: fc.integer({ min: 1, max: 500 }).map((n) => n / 100),
      cost: fc.integer({ min: 1, max: 10_000 }).map((n) => n / 100),
      price: fc.option(
        fc.integer({ min: 1, max: 10_000 }).map((n) => n / 100),
        { nil: undefined },
      ),
      prev: fc.option(
        fc.integer({ min: 1, max: 10_000 }).map((n) => n / 100),
        { nil: undefined },
      ),
    });
    const historyArb = fc.array(
      fc.record({
        time: fc.integer({ min: 1, max: 100 }).map((d) => d * 86_400_000),
        value: fc.integer({ min: 0, max: 10_000 }),
        contributions: fc.integer({ min: 0, max: 10_000 }),
      }),
      { maxLength: 10 },
    );
    fc.assert(
      fc.property(fc.array(holdingArb, { maxLength: 8 }), historyArb, (hSpecs, histSpecs) => {
        const holdings = hSpecs.map((h, i) => holding(`T${i}`, h.qty, h.cost, h.price, h.prev));
        const history = histSpecs.map((p) => snapshot(p.time, p.value, p.contributions));
        const stats = portfolioStatistics('usd', holdings, history, []);

        expect(totalPnl(stats)).toBe(stats.realizedPnl + stats.unrealizedPnl);
        expect(stats.winners + stats.losers).toBeLessThanOrEqual(stats.assetResults.length);
        for (let i = 1; i < stats.assetResults.length; i += 1) {
          const prev = stats.assetResults[i - 1];
          const curr = stats.assetResults[i];
          if (prev !== undefined && curr !== undefined) {
            expect(prev.totalPnl).toBeGreaterThanOrEqual(curr.totalPnl);
          }
        }
        if (stats.low !== undefined && stats.high !== undefined) {
          expect(stats.low.value).toBeLessThanOrEqual(stats.high.value);
        }
        expect(PortfolioStatistics.strict().parse(stats)).toEqual(stats);
      }),
      { numRuns: 100, seed: 0x4331_3067 },
    );
  });
});
