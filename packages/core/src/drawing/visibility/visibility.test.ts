// Ported from DegenView src/model/drawings/style.rs (visibility tests, GPL-3.0-only).
import { type DrawingVisibility, VISIBILITY_ROWS, type VisibilityRow } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import {
  ALL_VISIBLE,
  isAllVisible,
  showsOnTimeframe,
  showsRow,
  VISIBILITY_HAS_MINUTES_BIT,
  visibilityFromMask,
  visibilityRowOf,
  visibilityToMask,
  withVisibilityRow,
} from './index.ts';

// DegenView's `Timeframe::PRESETS`; its `YEAR_1` (12 months) is the protocol's `1Y`.
const PRESET_TIMEFRAMES = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '8h',
  '12h',
  '1D',
  '1W',
  '1M',
  '1Y',
] as const;

function everyRowShows(visibility: DrawingVisibility): boolean {
  return VISIBILITY_ROWS.every((row) => showsRow(visibility, row));
}

describe('drawing/visibility (DegenView model/drawings/style.rs)', () => {
  it('visibility_defaults_to_every_timeframe_and_decodes_from_nothing', () => {
    const visibility: DrawingVisibility = JSON.parse('{}') as DrawingVisibility;
    expect(isAllVisible(visibility)).toBe(true);
    expect(everyRowShows(visibility)).toBe(true);
    for (const timeframe of PRESET_TIMEFRAMES) {
      expect(showsOnTimeframe(visibility, timeframe), timeframe).toBe(true);
    }
  });

  it('timeframes_are_shown_under_the_row_of_their_unit', () => {
    const cases: ReadonlyArray<readonly [string, VisibilityRow]> = [
      ['1m', 'minutes'],
      ['22m', 'minutes'],
      ['1h', 'hours'],
      ['24h', 'hours'],
      ['1D', 'days'],
      ['365D', 'days'],
      ['1W', 'weeks'],
      ['2M', 'months'],
      ['1M', 'months'],
      ['3M', 'quarters'],
      ['6M', 'quarters'],
      ['7M', 'years'],
      ['1Y', 'years'],
    ];
    for (const [timeframe, row] of cases) {
      expect(visibilityRowOf(timeframe), timeframe).toBe(row);
    }
  });

  it('a_damaged_visibility_mask_shows_everywhere_and_bits_are_fixed_per_row', () => {
    for (const mask of [0, VISIBILITY_HAS_MINUTES_BIT]) {
      const damaged = visibilityFromMask(mask);
      expect(isAllVisible(damaged)).toBe(true);
      expect(everyRowShows(damaged)).toBe(true);
    }
    // The saved bit positions match DegenView: Day is bit 1, Week bit 2, Minutes bit 6.
    const weeklyOff = withVisibilityRow(ALL_VISIBLE, 'weeks', false);
    expect(visibilityToMask(weeklyOff)).toBe(0b1111_1011);
    expect(showsOnTimeframe(weeklyOff, '1W')).toBe(false);
    expect(showsOnTimeframe(weeklyOff, '1D')).toBe(true);

    const minutesOff = withVisibilityRow(ALL_VISIBLE, 'minutes', false);
    expect(visibilityToMask(minutesOff)).toBe(0b1011_1111);
    expect(showsOnTimeframe(minutesOff, '1m')).toBe(false);
    expect(showsOnTimeframe(minutesOff, '1h')).toBe(true);
  });

  it('a damaged visibility with every row false shows everywhere, as a damaged mask does', () => {
    const allFalse: DrawingVisibility = {
      minutes: false,
      hours: false,
      days: false,
      weeks: false,
      months: false,
      quarters: false,
      years: false,
    };
    expect(isAllVisible(allFalse)).toBe(true);
    expect(everyRowShows(allFalse)).toBe(true);
  });

  it('a_drawing_saved_visible_everywhere_before_minutes_stays_visible_on_minutes', () => {
    // The old build's "every timeframe": its six bits, no Minutes bit.
    const saved = visibilityFromMask(63);
    expect(isAllVisible(saved)).toBe(true);
    expect(showsOnTimeframe(saved, '15m')).toBe(true);
    expect(showsOnTimeframe(saved, '1Y')).toBe(true);
  });

  it('an_older_partial_mask_keeps_minutes_with_the_hours', () => {
    // Shown on Day and Week only: hidden from hours, so hidden from minutes.
    const dailyWeekly = visibilityFromMask(6);
    expect(showsOnTimeframe(dailyWeekly, '1D')).toBe(true);
    expect(showsOnTimeframe(dailyWeekly, '1W')).toBe(true);
    expect(showsOnTimeframe(dailyWeekly, '4h')).toBe(false);
    expect(showsOnTimeframe(dailyWeekly, '5m')).toBe(false);

    // Shown on hours and months: shown on minutes too.
    const intraday = visibilityFromMask(9);
    expect(showsOnTimeframe(intraday, '1h')).toBe(true);
    expect(showsOnTimeframe(intraday, '30m')).toBe(true);
    expect(showsOnTimeframe(intraday, '1D')).toBe(false);

    // Editing such a visibility keeps the choice as made.
    const edited = withVisibilityRow(dailyWeekly, 'minutes', true);
    expect(showsOnTimeframe(edited, '1m')).toBe(true);
    expect(showsOnTimeframe(edited, '1h')).toBe(false);

    const hidden = withVisibilityRow(intraday, 'minutes', false);
    expect(showsOnTimeframe(hidden, '1m')).toBe(false);
    expect(showsOnTimeframe(hidden, '1h')).toBe(true);
  });

  it('visibility_toggles_one_row_and_keeps_at_least_one', () => {
    const onlyDay = VISIBILITY_ROWS.filter((row) => row !== 'days').reduce<DrawingVisibility>(
      (visibility, row) => withVisibilityRow(visibility, row, false),
      ALL_VISIBLE,
    );
    expect(showsOnTimeframe(onlyDay, '1D')).toBe(true);
    expect(showsOnTimeframe(onlyDay, '1h')).toBe(false);
    expect(showsOnTimeframe(onlyDay, '1m')).toBe(false);
    expect(isAllVisible(onlyDay)).toBe(false);
    // The last visible row cannot be hidden.
    expect(withVisibilityRow(onlyDay, 'days', false)).toEqual(onlyDay);
    expect(showsOnTimeframe(withVisibilityRow(onlyDay, 'hours', true), '1h')).toBe(true);
  });
});
