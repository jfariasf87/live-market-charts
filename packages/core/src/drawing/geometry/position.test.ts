// Ported from DegenView src/model/forecast/position.rs (GPL-3.0-only).
// Note: `nothing_that_trades_or_alerts_reads_the_drawings` (which uses Rust `include_str!` to grep
// source files) is skipped because `@md/core` compiles with `types: []` (no `node:fs`); module
// isolation between paper/alerts and drawings is enforced structurally by `tools/layering.test.ts`.
import { describe, expect, it } from 'vitest';
import { baseStyleDefaults } from '../style/index.ts';
import {
  forecastResult,
  type PositionBar,
  type PositionSizing,
  positionOutcome,
  positionStats,
  profitAt,
  sizingFromPositionOptions,
} from './index.ts';

function sizing(): PositionSizing {
  return {
    account: 1_000,
    lot: 1,
    risk: 25,
    riskIsPercent: true,
    leverage: 1,
    pointValue: 1,
    qtyPrecision: 2,
  };
}

function bar(low: number, high: number, close: number): PositionBar {
  return { high, low, close };
}

function close(a: number | null, b: number): boolean {
  return a !== null && Math.abs(a - b) < 1e-9;
}

describe('drawing/geometry position (DegenView model/forecast/position.rs)', () => {
  it('a_long_with_a_two_to_one_reward_works_out_by_hand', () => {
    // Entry 100, stop 95 (risk 5), target 110 (reward 10). Account 1,000, risking 25%: 250.
    // Risk quantity 250 / 5 = 50; leverage quantity 1,000 / 100 = 10: the smaller is 10.
    const s = positionStats('long', 100, 95, 110, sizing());
    expect(close(s.targetDistance, 10)).toBe(true);
    expect(close(s.stopDistance, 5)).toBe(true);
    expect(close(s.targetPercent, 10)).toBe(true);
    expect(close(s.stopPercent, 5)).toBe(true);
    expect(close(s.riskReward, 2)).toBe(true);
    expect(close(s.riskSize, 250)).toBe(true);
    expect(close(s.quantity, 10)).toBe(true);
    // 10 lots: +100 at the target, -50 at the stop.
    expect(close(s.profit, 100)).toBe(true);
    expect(close(s.loss, -50)).toBe(true);
    expect(close(s.balanceAtTarget, 1_100)).toBe(true);
    expect(close(s.balanceAtStop, 950)).toBe(true);
  });

  it('leverage_lifts_the_cap_on_the_quantity_and_the_risk_sets_it_when_smaller', () => {
    const s = positionStats('long', 100, 95, 110, { ...sizing(), leverage: 10 });
    expect(close(s.quantity, 50)).toBe(true);
    expect(close(s.profit, 500)).toBe(true);
    expect(close(s.loss, -250)).toBe(true);
  });

  it('a_short_is_the_mirror_of_a_long', () => {
    const short = positionStats('short', 100, 105, 90, sizing());
    const long = positionStats('long', 100, 95, 110, sizing());
    expect(close(short.targetDistance, 10)).toBe(true);
    expect(close(short.stopDistance, 5)).toBe(true);
    expect(close(short.riskReward, 2)).toBe(true);
    expect(short.quantity).toBe(long.quantity);
    expect(long.profit !== null && close(short.profit, long.profit)).toBe(true);
    expect(long.loss !== null && close(short.loss, long.loss)).toBe(true);
    expect(close(short.balanceAtTarget, 1_100)).toBe(true);
  });

  it('a_short_loses_when_the_price_rises_and_a_long_when_it_falls', () => {
    const s = sizing();
    expect(close(profitAt('long', 100, 103, 10, s), 30)).toBe(true);
    expect(close(profitAt('long', 100, 97, 10, s), -30)).toBe(true);
    expect(close(profitAt('short', 100, 103, 10, s), -30)).toBe(true);
    expect(close(profitAt('short', 100, 97, 10, s), 30)).toBe(true);
  });

  it('a_risk_amount_is_used_as_it_is_and_the_point_value_and_lot_scale_the_money', () => {
    const base: PositionSizing = {
      ...sizing(),
      risk: 100,
      riskIsPercent: false,
      leverage: 100,
    };
    const plain = positionStats('long', 100, 95, 110, base);
    expect(close(plain.riskSize, 100)).toBe(true);
    expect(close(plain.quantity, 20)).toBe(true);
    expect(close(plain.loss, -100)).toBe(true);
    const scaled = positionStats('long', 100, 95, 110, { ...base, lot: 0.5, pointValue: 2 });
    expect(close(scaled.quantity, 20)).toBe(true);
    expect(close(scaled.loss, -100)).toBe(true);
  });

  it('the_quantity_is_rounded_to_its_precision', () => {
    const base: PositionSizing = { ...sizing(), risk: 10, leverage: 100, qtyPrecision: 2 };
    const two = positionStats('long', 100, 97, 103, base);
    expect(two.quantity).toBe(33.33);
    const none = positionStats('long', 100, 97, 103, { ...base, qtyPrecision: 0 });
    expect(none.quantity).toBe(33);
  });

  it('a_stop_on_the_wrong_side_has_no_risk_to_size', () => {
    const s = positionStats('long', 100, 105, 110, sizing());
    expect(close(s.stopDistance, -5)).toBe(true);
    expect(s.riskReward).toBeNull();
    expect(s.quantity).toBeNull();
    expect([s.profit, s.loss]).toEqual([null, null]);
    expect(s.balanceAtTarget).toBeNull();
    expect(close(s.targetDistance, 10)).toBe(true);
  });

  it('a_target_on_the_wrong_side_is_a_loss_not_an_error', () => {
    const s = positionStats('long', 100, 95, 90, sizing());
    expect(close(s.targetDistance, -10)).toBe(true);
    expect(close(s.riskReward, -2)).toBe(true);
    expect(s.profit !== null && s.profit < 0).toBe(true);
  });

  it('nothing_is_nan_or_infinite_whatever_the_inputs', () => {
    const degenerate: readonly (readonly [number, number, number])[] = [
      [100, 100, 100],
      [0, 0, 0],
      [100, Number.NaN, 110],
      [Number.POSITIVE_INFINITY, 95, 110],
      [-100, -95, -110],
      [1e-300, 0, 1e300],
    ];
    for (const [entry, stop, target] of degenerate) {
      for (const side of ['long', 'short'] as const) {
        const s = positionStats(side, entry, stop, target, sizing());
        const values = [
          s.targetPercent,
          s.stopPercent,
          s.riskReward,
          s.quantity,
          s.profit,
          s.loss,
          s.balanceAtTarget,
          s.balanceAtStop,
        ];
        for (const value of values) {
          if (value !== null) {
            expect(Number.isFinite(value)).toBe(true);
          }
        }
      }
    }
  });

  it('a_zero_distance_stop_has_no_reward_over_risk', () => {
    const s = positionStats('long', 100, 100, 110, sizing());
    expect(s.riskReward).toBeNull();
    expect(s.quantity).toBeNull();
  });

  it('unusable_settings_give_no_quantity', () => {
    const broken: readonly Partial<PositionSizing>[] = [
      { lot: 0 },
      { leverage: 0 },
      { pointValue: -1 },
      { account: Number.NaN },
    ];
    for (const patch of broken) {
      const s = positionStats('long', 100, 95, 110, { ...sizing(), ...patch });
      expect(s.quantity).toBeNull();
    }
    // Zero risk is a valid setting: a quantity of nothing.
    expect(positionStats('long', 100, 95, 110, { ...sizing(), risk: 0 }).quantity).toBe(0);
  });

  it('the_first_level_reached_after_the_entry_bar_decides', () => {
    const bars = [bar(99, 101, 100), bar(98, 104, 103), bar(100, 111, 110), bar(90, 100, 92)];
    expect(positionOutcome('long', 95, 110, bars, 0, 3)).toEqual({ kind: 'target', bar: 2 });
    const falling = [bar(99, 101, 100), bar(94, 100, 95), bar(100, 112, 111)];
    expect(positionOutcome('long', 95, 110, falling, 0, 2)).toEqual({ kind: 'stop', bar: 1 });
  });

  it('a_bar_that_reaches_both_counts_as_the_stop', () => {
    const bars = [bar(99, 101, 100), bar(90, 115, 100)];
    expect(positionOutcome('long', 95, 110, bars, 0, 1)).toEqual({ kind: 'stop', bar: 1 });
  });

  it('a_short_reaches_its_target_below_and_its_stop_above', () => {
    const bars = [bar(99, 101, 100), bar(96, 103, 97), bar(89, 98, 90)];
    expect(positionOutcome('short', 105, 90, bars, 0, 2)).toEqual({ kind: 'target', bar: 2 });
    const rising = [bar(99, 101, 100), bar(99, 106, 105)];
    expect(positionOutcome('short', 105, 90, rising, 0, 1)).toEqual({ kind: 'stop', bar: 1 });
  });

  it('a_position_nothing_has_reached_is_open_at_the_last_close', () => {
    const bars = [bar(99, 101, 100), bar(98, 104, 103), bar(100, 106, 104.5)];
    expect(positionOutcome('long', 95, 110, bars, 0, 2)).toEqual({ kind: 'open', last: 104.5 });
    expect(positionOutcome('long', 95, 110, bars, 0, 99)).toEqual({ kind: 'open', last: 104.5 });
    expect(positionOutcome('long', 95, 110, bars, 50, 60)).toEqual({ kind: 'open', last: 104.5 });
    expect(positionOutcome('long', 95, 110, [], 0, 5)).toBeNull();
  });

  it('only_the_bars_given_are_read', () => {
    const all = [bar(99, 101, 100), bar(98, 104, 103), bar(100, 106, 104.5), bar(104, 120, 118)];
    expect(positionOutcome('long', 95, 110, all.slice(0, 3), 0, 10)).toEqual({
      kind: 'open',
      last: 104.5,
    });
    expect(positionOutcome('long', 95, 110, all, 0, 10)).toEqual({ kind: 'target', bar: 3 });
  });

  it('a_forecast_succeeds_when_a_bar_reaches_the_target_and_fails_when_time_runs_out', () => {
    const bars = [bar(99, 101, 100), bar(98, 103, 102), bar(100, 108, 107), bar(104, 112, 110)];
    expect(forecastResult(100, 106, bars, 0, 3)).toBe('success');
    expect(forecastResult(100, 115, bars, 0, 3)).toBe('failure');
    expect(forecastResult(100, 115, bars, 0, 9)).toBeNull();
    expect(forecastResult(100, 98.5, bars, 0, 3)).toBe('success');
    expect(forecastResult(100, 90, bars, 0, 3)).toBe('failure');
  });

  it('a_forecast_with_nothing_to_judge_has_no_result', () => {
    const bars = [bar(99, 101, 100), bar(98, 103, 102)];
    expect(forecastResult(100, 100, bars, 0, 1)).toBeNull();
    expect(forecastResult(100, 110, [], 0, 1)).toBeNull();
    expect(forecastResult(Number.NaN, 110, bars, 0, 1)).toBeNull();
    expect(forecastResult(100, 110, bars, 1, 1)).toBeNull();
    expect(forecastResult(100, 110, bars, 5, 9)).toBeNull();
  });

  it('a_forecast_reads_only_the_bars_it_is_given', () => {
    const all = [bar(99, 101, 100), bar(98, 103, 102), bar(100, 120, 118)];
    expect(forecastResult(100, 110, all.slice(0, 2), 0, 2)).toBeNull();
    expect(forecastResult(100, 110, all, 0, 2)).toBe('success');
  });

  it('adapts resolved drawing position options into PositionSizing', () => {
    expect(sizingFromPositionOptions(baseStyleDefaults().position)).toEqual(sizing());
  });
});
