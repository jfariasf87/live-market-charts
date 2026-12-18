// Ported from DegenView src/pine_studio/drawer/trades.rs and src/ui/pine/report.rs (GPL-3.0-only).
import type { OpenTrade, StrategyReport, Trade } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import {
  computeStrategySummary,
  formatMoney,
  formatPercent,
  formatRatio,
  formatReportPrice,
  formatSignedMoney,
  heldBars,
  openTradeExcursions,
  syntheticFillNotice,
  TRADE_LIMIT,
  tradeDetails,
  visibleClosedTrades,
} from './strategyReport.ts';

function makeTrade(overrides: Partial<Trade> = {}): Trade {
  return {
    id: 1,
    entryId: 'Long',
    entryComment: '',
    exitComment: '',
    exitId: 'Exit',
    isLong: true,
    quantity: 1,
    entryBar: 10,
    entryTime: 0,
    entryPrice: 100,
    exitBar: 15,
    exitTime: 0,
    exitPrice: 110,
    commission: 0,
    profit: 10,
    maxRunup: 12,
    maxDrawdown: 2,
    ...overrides,
  };
}

function makeReport(overrides: Partial<StrategyReport> = {}): StrategyReport {
  return {
    settings: {
      initialCapital: 10_000,
      quantityType: 'fixed',
      quantityValue: 1,
      commissionType: 'percent',
      commissionValue: 0,
      slippage: 0,
      pyramiding: 1,
      currency: null,
      processOrdersOnClose: false,
      calcOnEveryTick: false,
    },
    trades: [],
    openTrades: [],
    equity: [],
    openProfit: 0,
    chart: 'standard',
    ...overrides,
  };
}

describe('strategy report formatting (DegenView trades.rs & report.rs)', () => {
  it('a_trade_is_held_for_the_bars_between_its_entry_and_exit', () => {
    expect(heldBars(makeTrade({ entryBar: 10, exitBar: 10 }))).toBe('0 bars');
    expect(heldBars(makeTrade({ entryBar: 10, exitBar: 11 }))).toBe('1 bar');
    expect(heldBars(makeTrade({ entryBar: 10, exitBar: 22 }))).toBe('12 bars');
  });

  it('hovering_names_the_times_only_when_the_trade_has_them', () => {
    const withoutTime = makeTrade({ entryId: 'Long', exitId: 'Exit', quantity: 1 });
    expect(tradeDetails(withoutTime)).toBe('Long \u2192 Exit \u00b7 qty 1');

    const withTime = makeTrade({
      entryId: 'Long',
      exitId: 'Exit',
      quantity: 1,
      entryTime: 1_700_000_000_000,
      exitTime: 1_700_003_600_000,
    });
    const text = tradeDetails(withTime);
    expect(text.split('\n')).toHaveLength(2);
    expect(text.endsWith('Long \u2192 Exit \u00b7 qty 1')).toBe(true);
  });

  it('money_and_signed_money_group_and_keep_two_decimals', () => {
    expect(formatMoney(1_234.5)).toBe('1,234.50');
    expect(formatMoney(0)).toBe('0.00');
    expect(formatMoney(-0.001)).toBe('0.00');
    expect(formatSignedMoney(12)).toBe('+12.00');
    expect(formatSignedMoney(-12)).toBe('-12.00');
    expect(formatSignedMoney(0)).toBe('+0.00');
  });

  it('percent_and_ratio_match_the_swift_format', () => {
    expect(formatPercent(0.233_49, false)).toBe('23.35%');
    expect(formatPercent(0.233_49, true)).toBe('+23.35%');
    expect(formatPercent(-0.041, true)).toBe('-4.10%');
    expect(formatRatio(1)).toBe('1.00');
    expect(formatRatio(0)).toBe('0.00');
  });

  it('price_keeps_significant_digits_and_groups', () => {
    expect(formatReportPrice(67_432.1)).toBe('67,432.1');
    expect(formatReportPrice(0.000_002_78)).toBe('0.00000278');
    expect(formatReportPrice(0)).toBe('0');
    expect(formatReportPrice(1.5)).toBe('1.5');
    expect(formatReportPrice(-3.25)).toBe('-3.25');
  });
});

describe('strategy summary calculations', () => {
  it('computes net profit, win rate, profit factor, average trade, drawdown and equity without per-bar equity', () => {
    const report = makeReport({
      trades: [
        makeTrade({ id: 1, profit: 500 }),
        makeTrade({ id: 2, profit: -200 }),
        makeTrade({ id: 3, profit: 100 }),
      ],
      openProfit: 50,
      equity: [],
    });
    const summary = computeStrategySummary(report);
    expect(summary.netProfit).toBe(400);
    expect(summary.grossProfit).toBe(600);
    expect(summary.grossLoss).toBe(200);
    expect(summary.closedTrades).toBe(3);
    expect(summary.winCount).toBe(2);
    expect(summary.winRate).toBeCloseTo(2 / 3);
    expect(summary.profitFactor).toBeCloseTo(3);
    expect(summary.averageTrade).toBeCloseTo(400 / 3);
    expect(summary.finalEquity).toBe(10_450);
    expect(summary.returnFraction).toBeCloseTo(0.045);
    // Peak after trade 1 = 10,500; trough after trade 2 = 10,300 -> drop 200 (200 / 10500)
    expect(summary.maxDrawdown).toBe(200);
    expect(summary.maxDrawdownFraction).toBeCloseTo(200 / 10_500);
  });

  it('returns null win rate, profit factor and avg trade when there are no closed trades', () => {
    const summary = computeStrategySummary(makeReport());
    expect(summary.winRate).toBeNull();
    expect(summary.profitFactor).toBeNull();
    expect(summary.averageTrade).toBeNull();
    expect(summary.finalEquity).toBe(10_000);
    expect(summary.maxDrawdown).toBe(0);
  });

  it('computes open trade excursions for long and short positions', () => {
    const longOpen: OpenTrade = {
      entryId: 'L',
      entryComment: '',
      isLong: true,
      quantity: 2,
      entryBar: 5,
      entryTime: 1_700_000_000_000,
      entryPrice: 100,
      entryCommission: 1,
      highestPrice: 115,
      lowestPrice: 95,
    };
    expect(openTradeExcursions(longOpen)).toEqual({ runUp: 30, drawdown: 10 });

    const shortOpen: OpenTrade = {
      ...longOpen,
      isLong: false,
      highestPrice: 112,
      lowestPrice: 90,
    };
    expect(openTradeExcursions(shortOpen)).toEqual({ runUp: 20, drawdown: 24 });
  });

  it('lists newest closed trades first and caps at TRADE_LIMIT', () => {
    const many = Array.from({ length: TRADE_LIMIT + 15 }, (_, index) =>
      makeTrade({ id: index + 1 }),
    );
    const result = visibleClosedTrades(many);
    expect(result.total).toBe(TRADE_LIMIT + 15);
    expect(result.truncated).toBe(true);
    expect(result.shown).toHaveLength(TRADE_LIMIT);
    expect(result.shown[0]?.id).toBe(TRADE_LIMIT + 15);
    expect(result.shown[TRADE_LIMIT - 1]?.id).toBe(16);
  });

  it('produces a fill notice only for constructed chart types', () => {
    expect(syntheticFillNotice('standard')).toBeNull();
    expect(syntheticFillNotice('renko')).toContain('Renko');
    expect(syntheticFillNotice('heikin_ashi')).toContain('Heikin Ashi');
  });
});
