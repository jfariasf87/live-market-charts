// Ported from DegenView src/ui/kit/timeframe_picker/tests.rs and warning.rs (GPL-3.0-only).
// The picker's chips, the arrow keys' steps across them, what the field reads, which timeframe
// Return would chart, and the warning line. DegenView's grid takes the pinned timeframes; here it
// takes the chart's own timeframe when it is no preset, through the same parameter.
import { makeTimeframe, PRESET_TIMEFRAMES, type TimeUnit } from '@md/core/market/timeframe';
import type { Timeframe } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import {
  cannotChart,
  gridTimeframes,
  highlighted,
  readTyped,
  refusalSentence,
  SECTION_TITLES,
  stepFrom,
  type TimeframeGrid,
  timeframeGrid,
} from './timeframes.ts';

function custom(count: number, unit: TimeUnit): Timeframe {
  const made = makeTimeframe(count, unit);
  if (!made.ok) throw new Error('in range');
  return made.value;
}

function labels(grid: TimeframeGrid, section: 'minutes' | 'hours' | 'days_and_up'): Timeframe[] {
  const found = grid.sections.find((each) => each.section === section);
  if (found === undefined) throw new Error('every section is listed');
  return [...found.timeframes];
}

describe('the chips', () => {
  it('the_presets_fill_three_sections', () => {
    const grid = timeframeGrid([]);
    expect(labels(grid, 'minutes')).toEqual(['1m', '5m', '15m', '30m']);
    expect(labels(grid, 'hours')).toEqual(['1h', '4h', '8h', '12h']);
    expect(labels(grid, 'days_and_up')).toEqual(['1D', '1W', '1M', '1Y']);
    expect(SECTION_TITLES.days_and_up).toBe('Days and up');
  });

  it('a_pinned_timeframe_joins_its_section_by_duration', () => {
    const grid = timeframeGrid([
      custom(22, 'minute'),
      custom(3, 'hour'),
      custom(2, 'day'),
      custom(2, 'minute'),
    ]);
    expect(labels(grid, 'minutes')).toEqual(['1m', '2m', '5m', '15m', '22m', '30m']);
    expect(labels(grid, 'hours')).toEqual(['1h', '3h', '4h', '8h', '12h']);
    expect(labels(grid, 'days_and_up')).toEqual(['1D', '2D', '1W', '1M', '1Y']);
  });

  it('a_preset_or_a_repeat_among_the_pinned_is_listed_once', () => {
    const grid = timeframeGrid(['1h', custom(22, 'minute'), custom(22, 'minute')]);
    expect(gridTimeframes(grid)).toHaveLength(PRESET_TIMEFRAMES.length + 1);
  });
});

describe('the arrow keys', () => {
  it('up_and_down_keep_the_column_and_clamp_to_the_row', () => {
    const grid = timeframeGrid([]);
    // Minutes: 1m 5m 15m 30m. Hours: 1h 4h 8h 12h. Days and up: 1D 1W 1M 1Y.
    expect(stepFrom(grid, '5m', 'down')).toBe('4h');
    expect(stepFrom(grid, '12h', 'down')).toBe('1Y');
    expect(stepFrom(grid, '1Y', 'down')).toBeNull();
    expect(stepFrom(grid, '1Y', 'up')).toBe('12h');
    const pinned = timeframeGrid([custom(22, 'minute')]);
    // Minutes: 1m 5m 15m 22m / 30m. The wrapped row is shorter than the column.
    expect(stepFrom(pinned, '15m', 'down')).toBe('30m');
    expect(stepFrom(pinned, '30m', 'down')).toBe('1h');
    expect(stepFrom(grid, '1m', 'up')).toBeNull();
  });

  it('left_and_right_walk_the_chips_in_reading_order', () => {
    const grid = timeframeGrid([]);
    expect(stepFrom(grid, '30m', 'right')).toBe('1h');
    expect(stepFrom(grid, '1h', 'left')).toBe('30m');
    expect(stepFrom(grid, '1m', 'left')).toBeNull();
    expect(stepFrom(grid, '1Y', 'right')).toBeNull();
  });

  it('from_a_typed_timeframe_down_goes_to_the_first_chip', () => {
    const grid = timeframeGrid([]);
    const typed = custom(22, 'minute');
    expect(stepFrom(grid, typed, 'down')).toBe('1m');
    expect(stepFrom(grid, typed, 'up')).toBeNull();
  });
});

describe('the field', () => {
  it('the_field_is_read_as_a_timeframe', () => {
    expect(readTyped('')).toEqual({ kind: 'empty' });
    expect(readTyped('   ')).toEqual({ kind: 'empty' });
    expect(readTyped('22m')).toEqual({ kind: 'valid', timeframe: custom(22, 'minute') });
    expect(readTyped('60')).toEqual({ kind: 'valid', timeframe: '1h' });
    expect(readTyped('30s')).toEqual({ kind: 'invalid', error: { kind: 'seconds_unsupported' } });
    expect(readTyped('soon').kind).toBe('invalid');
  });

  it('the_highlight_follows_the_arrows_then_the_text_then_the_current_timeframe', () => {
    const current = '1h';
    expect(highlighted('', null, current)).toBe(current);
    expect(highlighted('22m', null, current)).toBe(custom(22, 'minute'));
    expect(highlighted('22m', '1D', current)).toBe('1D');
    expect(highlighted('30s', null, current)).toBeNull();
  });
});

describe('the warning line', () => {
  it('one_source_is_named', () => {
    expect(cannotChart(['binance', 'coin_gecko', 'coin_gecko'], '1m')).toBe(
      "CoinGecko can't chart 1m",
    );
  });

  it('nothing_is_said_when_every_source_can', () => {
    expect(cannotChart(['binance', 'polymarket'], '1m')).toBeNull();
    expect(cannotChart([], '1m')).toBeNull();
  });

  it('two_sources_are_named_and_more_are_counted', () => {
    expect(refusalSentence(['coin_gecko', 'alpaca'], '5m')).toBe(
      "CoinGecko and Alpaca (IEX) can't chart 5m",
    );
    expect(refusalSentence(['coin_gecko', 'alpaca', 'binance'], '5m')).toBe(
      "3 sources can't chart 5m",
    );
  });
});
