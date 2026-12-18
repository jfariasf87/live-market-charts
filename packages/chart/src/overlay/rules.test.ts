// Ported from DegenView src/workspace/overlay/actions.rs (its tests of the axis mode and of which
// charts take an overlay) (GPL-3.0-only). The workspace applies these rules to its charts; here
// they are pure, for the app (W-02b) to apply with the edit, so each test keeps its inputs and
// expectations and drops the workspace around them.
import { addOverlay, applyOverlayCommand } from '@md/core/chart/overlay';
import type { CompareOverlay, PriceScaleMode } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import {
  axisCannotCompare,
  modeAfterAdding,
  modeAfterEditing,
  revertsToRegular,
  takesOverlays,
} from './rules.ts';
import { BTC } from './testing.ts';

/** `symbol` added to `list` as the Compare picker adds it, and the axis it leaves. */
function add(
  list: readonly CompareOverlay[],
  symbol: string,
  mode: PriceScaleMode,
): { list: CompareOverlay[]; mode: PriceScaleMode } {
  return {
    list: addOverlay(list, BTC, { source: 'binance', symbol }).overlays,
    mode: modeAfterAdding(list, mode),
  };
}

describe('what compared markets do to the axis (actions.rs)', () => {
  it('adding_draws_on_the_chart_alone_and_switches_regular_to_percent', () => {
    const a = add([], 'ETHUSDT', 'regular');
    expect(a.list.map((overlay) => overlay.market.symbol)).toEqual(['ETHUSDT']);
    expect(a.mode).toBe('percent');
    // Only the first: once the chart compares something, the axis the user picked is theirs.
    expect(add(a.list, 'SOLUSDT', 'regular').mode).toBe('regular');
  });

  it('a_chart_already_on_log_or_indexed_keeps_its_mode', () => {
    expect(add([], 'ETHUSDT', 'indexed_to_100').mode).toBe('indexed_to_100');
    expect(add([], 'ETHUSDT', 'logarithmic').mode).toBe('logarithmic');
    expect(add([], 'ETHUSDT', 'percent').mode).toBe('percent');
  });

  it('a_line_only_source_takes_no_overlay', () => {
    expect(takesOverlays('candles', 'polymarket')).toBe(false);
    expect(takesOverlays('line', 'coin_market_cap')).toBe(false);
    expect(takesOverlays('candles', 'binance')).toBe(true);
  });

  it('a_price_based_chart_type_takes_no_overlay', () => {
    for (const type of ['renko', 'kagi', 'line_break', 'point_and_figure', 'range'] as const) {
      expect(takesOverlays(type, 'binance'), type).toBe(false);
    }
    // DegenView's code counts Heikin Ashi as price-based (`is_synthetic`), though its docs list it
    // among the time-based types.
    expect(takesOverlays('heikin_ashi', 'binance')).toBe(false);
    expect(takesOverlays('area', 'binance')).toBe(true);
  });

  it('taking_the_last_compared_market_off_puts_the_axis_back_to_regular', () => {
    const a = add([], 'ETHUSDT', 'regular');
    const b = add(a.list, 'SOLUSDT', a.mode);
    expect(b.mode).toBe('percent');
    const [first, second] = b.list;
    // One left: still comparing, the axis stays.
    const one = applyOverlayCommand(b.list, { kind: 'remove', id: first?.id ?? '' }).overlays;
    expect(modeAfterEditing(one, b.mode)).toBe('percent');
    const none = applyOverlayCommand(one, { kind: 'remove', id: second?.id ?? '' }).overlays;
    expect(none).toEqual([]);
    expect(modeAfterEditing(none, b.mode)).toBe('regular');
  });

  it('remove_all_reverts_the_axis_too_but_a_logarithmic_axis_stays', () => {
    const a = add([], 'ETHUSDT', 'regular');
    const none = applyOverlayCommand(a.list, { kind: 'remove_all' }).overlays;
    expect(modeAfterEditing(none, a.mode)).toBe('regular');
    expect(modeAfterEditing(none, 'indexed_to_100')).toBe('regular');
    expect(modeAfterEditing(none, 'logarithmic')).toBe('logarithmic');
    expect(revertsToRegular('logarithmic')).toBe(false);
  });
});

describe('the Compare page’s notice (compare.rs)', () => {
  it('an axis that reads prices cannot compare a shown market on its scale', () => {
    const { list } = add([], 'ETHUSDT', 'regular');
    expect(axisCannotCompare(list, 'regular')).toBe(true);
    expect(axisCannotCompare(list, 'logarithmic')).toBe(true);
    expect(axisCannotCompare(list, 'percent')).toBe(false);
    expect(axisCannotCompare(list, 'indexed_to_100')).toBe(false);
    const hidden = list.map((overlay) => ({ ...overlay, visible: false }));
    expect(axisCannotCompare(hidden, 'regular')).toBe(false);
    const own = list.map((overlay) => ({
      ...overlay,
      scale: { kind: 'own' as const, group: '1' },
    }));
    expect(axisCannotCompare(own, 'regular')).toBe(false);
    expect(axisCannotCompare([], 'regular')).toBe(false);
  });
});
