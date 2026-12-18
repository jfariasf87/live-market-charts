// Ported from DegenView src/model/fib/{mod,style}.rs (GPL-3.0-only).
import { MAX_LEVEL_RATIO } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import { packRgba } from '../style/index.ts';
import {
  activeFibLevels,
  circleLevels,
  defaultFibLevel,
  extensionPrice,
  FIB_KINDS,
  type FibLevelEntry,
  fanLevels,
  fibFeaturesOf,
  fibKindFeatures,
  fibKindOfTool,
  fibKindPoints,
  fibKindTool,
  fibLevelsFrom,
  fibStyleForTool,
  gannAngles,
  levelLabel,
  MAX_SMALL_FIB_LEVELS,
  nextFibLevel,
  pitchfanLevels,
  pushFibLevel,
  removeFibLevel,
  restoreFibLevels,
  retracementLevels,
  retracementPrice,
  sanitizeFibLevelList,
  shiftFibLevel,
  squareArcs,
  squareFans,
  squareLevels,
  timeLine,
  timeZoneLevels,
  trendTimeLevels,
  wedgeLevels,
} from './index.ts';

const GRAY = packRgba(120, 123, 134, 255);
const RED = packRgba(242, 54, 69, 255);
const GREEN = packRgba(76, 175, 80, 255);

function level(ratio: number, color: number, enabled: boolean): FibLevelEntry {
  return { ratio, enabled, color, width: 2, dash: 'solid' };
}

describe('drawing/geometry fib model (DegenView model/fib/mod.rs)', () => {
  it('every_kind_is_one_tool_with_its_anchors', () => {
    for (const kind of FIB_KINDS) {
      expect(fibKindOfTool(fibKindTool(kind))).toBe(kind);
      expect(fibKindPoints(kind)).toBeGreaterThanOrEqual(2);
    }
  });

  it('a_retracement_puts_zero_on_the_end_and_one_on_the_start', () => {
    // A rise from 100 to 200: the 0.5 retracement is 150, the 0.618 is 138.2.
    expect(retracementPrice(100, 200, 0, false)).toBe(200);
    expect(retracementPrice(100, 200, 1, false)).toBe(100);
    expect(retracementPrice(100, 200, 0.5, false)).toBe(150);
    const p = retracementPrice(100, 200, 0.618, false);
    expect(p).not.toBeNull();
    if (p === null) return;
    expect(Math.abs(p - 138.2)).toBeLessThan(1e-9);
    // Falling from 200 to 100 mirrors it.
    const q = retracementPrice(200, 100, 0.618, false);
    expect(q).not.toBeNull();
    if (q === null) return;
    expect(Math.abs(q - 161.8)).toBeLessThan(1e-9);
    // Extensions run past either end.
    expect(retracementPrice(100, 200, -1, false)).toBe(300);
    expect(retracementPrice(100, 200, 2, false)).toBe(0);
  });

  it('a_log_retracement_is_the_geometric_mean_halfway', () => {
    const half = retracementPrice(100, 400, 0.5, true);
    expect(half).not.toBeNull();
    if (half === null) return;
    expect(Math.abs(half - 200)).toBeLessThan(1e-9);
    expect(retracementPrice(100, 400, 0.5, false)).toBe(250);
    // Levels at 0 and 1 are the anchors either way.
    const at0 = retracementPrice(100, 400, 0, true);
    const at1 = retracementPrice(100, 400, 1, true);
    expect(at0 !== null && Math.abs(at0 - 400) < 1e-9).toBe(true);
    expect(at1 !== null && Math.abs(at1 - 100) < 1e-9).toBe(true);
  });

  it('a_log_level_needs_positive_prices_and_otherwise_uses_the_difference', () => {
    expect(retracementPrice(-100, 100, 0.5, true)).toBe(0);
    expect(retracementPrice(0, 100, 0.5, true)).toBe(50);
  });

  it('a_level_that_is_not_a_number_has_no_price', () => {
    expect(retracementPrice(Number.NaN, 1, 0.5, false)).toBeNull();
    expect(retracementPrice(1, 2, Number.POSITIVE_INFINITY, false)).toBeNull();
    expect(retracementPrice(Number.MAX_VALUE, -Number.MAX_VALUE, 1e300, false)).toBeNull();
  });

  it('an_extension_projects_the_first_move_from_the_third_anchor', () => {
    expect(extensionPrice(100, 150, 130, 0, false)).toBe(130);
    expect(extensionPrice(100, 150, 130, 1, false)).toBe(180);
    const p = extensionPrice(100, 150, 130, 0.618, false);
    expect(p).not.toBeNull();
    if (p === null) return;
    expect(Math.abs(p - 160.9)).toBeLessThan(1e-9);
    // A falling first move projects downward, and a negative ratio the other way.
    expect(extensionPrice(150, 100, 120, 1, false)).toBe(70);
    expect(extensionPrice(100, 150, 130, -1, false)).toBe(80);
    // Swapping the first two anchors is the extension turned upside down.
    expect(extensionPrice(150, 100, 130, 1, false)).toBe(80);
  });

  it('a_log_extension_repeats_the_first_moves_percentage', () => {
    const p = extensionPrice(100, 200, 150, 1, true);
    expect(p !== null && Math.abs(p - 300) < 1e-9).toBe(true);
    const half = extensionPrice(100, 200, 150, 0.5, true);
    expect(half !== null && Math.abs(half - 150 * Math.SQRT2) < 1e-9).toBe(true);
    // A price at or below zero cannot be a ratio, so the difference is used.
    expect(extensionPrice(-10, 10, 0, 1, true)).toBe(20);
    expect(extensionPrice(Number.NaN, 1, 1, 1, false)).toBeNull();
  });

  it('a_time_line_is_counted_in_bars_from_its_origin', () => {
    expect(timeLine(10, 4, 3)).toBe(22);
    expect(timeLine(10, -4, 2)).toBe(2);
    expect(timeLine(10, 4, 0)).toBe(10);
    expect(timeLine(10, Number.POSITIVE_INFINITY, 1)).toBeNull();
    expect(timeLine(Number.NaN, 4, 1)).toBeNull();
    expect(timeLine(1e308, 1e308, 10)).toBeNull();
  });

  it('every_kind_has_the_levels_its_tool_draws_and_only_the_controls_it_honours', () => {
    for (const kind of FIB_KINDS) {
      const features = fibKindFeatures(kind);
      // Every tool but the spiral has levels to edit.
      expect(features.lists[0] === '').toBe(kind === 'spiral');
      // A tool that cannot show prices or percentages on its lines offers neither.
      const onThePriceAxis = kind === 'retracement' || kind === 'extension' || kind === 'channel';
      expect(features.prices).toBe(onThePriceAxis);
      expect(features.extend).toBe(onThePriceAxis);
      expect(fibFeaturesOf(fibKindTool(kind))).toEqual(features);
    }
    expect(fibFeaturesOf('rectangle')).toBeNull();
  });

  it('a_ratio_prints_as_a_value_or_a_percentage', () => {
    expect(levelLabel(0.618, false)).toBe('0.618');
    expect(levelLabel(1, false)).toBe('1');
    expect(levelLabel(0.5, true)).toBe('50%');
    expect(levelLabel(0.236, true)).toBe('23.6%');
    expect(levelLabel(4.236, true)).toBe('423.6%');
    expect(levelLabel(-0.5, false)).toBe('-0.5');
  });
});

describe('drawing/geometry fib style (DegenView model/fib/style.rs)', () => {
  it('a_level_set_adds_removes_and_reorders', () => {
    let set: FibLevelEntry[] = [];
    for (const ratio of [1, 2, 3]) {
      const res = pushFibLevel(set, level(ratio, GRAY, true), MAX_SMALL_FIB_LEVELS);
      expect(res.added).toBe(true);
      set = res.levels;
    }
    set = shiftFibLevel(set, 0, 1);
    expect(set.map((l) => l.ratio)).toEqual([2, 1, 3]);
    set = removeFibLevel(set, 1);
    expect(set.map((l) => l.ratio)).toEqual([2, 3]);
    set = shiftFibLevel(set, 1, 1);
    set = shiftFibLevel(set, 0, -1);
    expect(set).toHaveLength(2);
  });

  it('a_new_level_continues_the_list', () => {
    let set: FibLevelEntry[] = [];
    expect(nextFibLevel(set)).toEqual(defaultFibLevel());
    set = pushFibLevel(set, level(0.5, GREEN, false), MAX_SMALL_FIB_LEVELS).levels;
    const next = nextFibLevel(set);
    expect(next.ratio).toBe(1.5);
    expect(next.color).toBe(GREEN);
    expect(next.enabled).toBe(false);
    // It never goes past the largest ratio a level may have.
    set = pushFibLevel(set, level(MAX_LEVEL_RATIO, GREEN, true), MAX_SMALL_FIB_LEVELS).levels;
    expect(nextFibLevel(set).ratio).toBe(MAX_LEVEL_RATIO);
  });

  it('restoring_puts_every_list_back_and_leaves_the_switches', () => {
    const initial = fibStyleForTool('gann_square');
    expect(initial).not.toBeNull();
    if (!initial) return;
    const defaults = fibStyleForTool('gann_square');
    expect(defaults).not.toBeNull();
    if (!defaults) return;
    const edited = {
      ...initial,
      levels: removeFibLevel(initial.levels, 0),
      second: pushFibLevel(initial.second, level(9, RED, true), MAX_SMALL_FIB_LEVELS).levels,
      third: removeFibLevel(initial.third, 3),
      reverse: true,
      showLabels: false,
    };
    const restored = restoreFibLevels(edited, 'gann_square');
    expect(restored.levels).toEqual(defaults.levels);
    expect(restored.second).toEqual(defaults.second);
    expect(restored.third).toEqual(defaults.third);
    expect(restored.reverse && !restored.showLabels).toBe(true);
    // A tool with no levels of its own is left alone.
    expect(restoreFibLevels(restored, 'rectangle')).toEqual(restored);
  });

  it('a_full_set_refuses_another_level', () => {
    let set: FibLevelEntry[] = [];
    for (let index = 0; index < MAX_SMALL_FIB_LEVELS; index += 1) {
      const res = pushFibLevel(set, level(index, GRAY, true), MAX_SMALL_FIB_LEVELS);
      expect(res.added).toBe(true);
      set = res.levels;
    }
    expect(set).toHaveLength(MAX_SMALL_FIB_LEVELS);
    expect(pushFibLevel(set, level(99, GRAY, true), MAX_SMALL_FIB_LEVELS).added).toBe(false);
  });

  it('a_level_set_stores_as_a_plain_list', () => {
    const set = fibLevelsFrom(
      [level(0.5, GREEN, true), level(1, GRAY, false)],
      MAX_SMALL_FIB_LEVELS,
    );
    const json = JSON.parse(JSON.stringify(set)) as unknown;
    expect(Array.isArray(json)).toBe(true);
    expect((json as FibLevelEntry[]).length).toBe(2);
    const back = fibLevelsFrom(json as FibLevelEntry[], MAX_SMALL_FIB_LEVELS);
    expect(back).toEqual(set);
  });

  it('a_stored_list_longer_than_the_set_is_cut_to_it', () => {
    const rows: FibLevelEntry[] = [];
    for (let i = 0; i < 40; i += 1) {
      rows.push(level(i, GRAY, true));
    }
    const roundTripped = JSON.parse(JSON.stringify(rows)) as FibLevelEntry[];
    const set = fibLevelsFrom(roundTripped, MAX_SMALL_FIB_LEVELS);
    expect(set).toHaveLength(MAX_SMALL_FIB_LEVELS);
  });

  it('sanitizing_drops_bad_and_repeated_ratios_and_clamps_the_rest', () => {
    const bad: FibLevelEntry = { ...level(Number.NaN, GRAY, true), width: 5 };
    const set = sanitizeFibLevelList(
      [
        bad,
        level(0.5, GRAY, true),
        level(0.5, RED, true),
        level(1e9, GRAY, true),
        { ...defaultFibLevel(), width: Number.POSITIVE_INFINITY, ratio: 2 },
      ],
      MAX_SMALL_FIB_LEVELS,
    );
    expect(set.map((l) => l.ratio)).toEqual([0.5, MAX_LEVEL_RATIO, 2]);
    expect(set[0]?.color).toBe(GRAY);
    expect(set[2]?.width).toBe(2);
  });

  it('the_time_tools_default_to_the_librarys_levels', () => {
    const zone = activeFibLevels(timeZoneLevels()).map((l) => l.ratio);
    expect(zone).toEqual([0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89]);
    const trend = trendTimeLevels();
    expect(trend).toHaveLength(11);
    expect(activeFibLevels(trend)).toHaveLength(10);
    expect(fibStyleForTool('fib_time_zone')?.levels).toEqual(timeZoneLevels());
    expect(fibStyleForTool('fib_trend_time')?.levels).toEqual(trendTimeLevels());
    expect(fibStyleForTool('fib_channel')?.labelV).toBe('middle');
    expect(fibStyleForTool('rectangle')).toBeNull();
  });

  it('the_other_tools_default_to_the_librarys_levels', () => {
    const ratios = (levels: readonly FibLevelEntry[]): number[] => levels.map((l) => l.ratio);
    expect(ratios(fanLevels())).toEqual([0, 0.25, 0.382, 0.5, 0.618, 0.75, 1]);
    const circles = circleLevels();
    expect(circles).toHaveLength(11);
    expect(activeFibLevels(circles)).toHaveLength(11);
    expect(activeFibLevels(wedgeLevels())).toHaveLength(6);
    const fan = pitchfanLevels();
    expect(fan).toHaveLength(9);
    expect(ratios(activeFibLevels(fan))).toEqual([0.5, 1]);
    const speed = fibStyleForTool('fib_speed_fan');
    expect(speed?.levels).toHaveLength(7);
    expect(speed?.second).toHaveLength(7);
    expect(fibStyleForTool('fib_spiral')?.levels).toEqual([]);
  });

  it('the_gann_tools_default_to_the_librarys_angles_levels_and_arcs', () => {
    const ratios = (levels: readonly FibLevelEntry[]): number[] => levels.map((l) => l.ratio);
    const fan = gannAngles();
    expect(fan).toHaveLength(9);
    expect(activeFibLevels(fan)).toHaveLength(9);
    expect(ratios(fan)).toEqual([0.125, 0.25, 1 / 3, 0.5, 1, 2, 3, 4, 8]);
    expect(ratios(squareLevels())).toEqual([0, 0.25, 0.382, 0.5, 0.618, 1]);
    const fans = squareFans();
    expect(fans).toHaveLength(11);
    expect(ratios(activeFibLevels(fans))).toEqual([2, 1, 0.5]);
    const arcs = squareArcs();
    expect(arcs).toHaveLength(11);
    expect(activeFibLevels(arcs)).toHaveLength(11);
    expect(arcs.filter((a) => Boolean(a.alt))).toHaveLength(5);
    expect(fibStyleForTool('gann_square')?.showLabels).toBe(true);
    expect(fibStyleForTool('gann_square_fixed')?.showLabels).toBe(false);
    expect(fibStyleForTool('gann_box')?.grid.enabled).toBe(false);
  });

  it('the_retracement_defaults_are_the_libraries_twenty_four_slots', () => {
    const levels = retracementLevels();
    expect(levels).toHaveLength(24);
    const active = activeFibLevels(levels);
    expect(active).toHaveLength(11);
    expect(active.map((l) => l.ratio)).toEqual([
      0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236,
    ]);
  });
});
