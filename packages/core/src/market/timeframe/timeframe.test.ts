// Ported from DegenView src/model/market/timeframe/tests.rs (12 of its 15 tests, GPL-3.0-only). The
// other 3 tested the text DegenView's own saved data holds, which this app does not import.
import { TIMEFRAME_PATTERN, type Timeframe } from '@md/protocol/base';
import { canonicalTimeframe, fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import {
  compareTimeframes,
  isIntraday,
  makeTimeframe,
  nominalMs,
  PRESET_TIMEFRAMES,
  parseTimeframe,
  TIME_UNITS,
  type TimeframeParseError,
  type TimeUnit,
  timeframeDescription,
  timeframeErrorMessage,
  timeframeInterval,
  timeframeLabel,
  timeframeParts,
  timeframeSection,
  timeUnitMaxCount,
} from './index.ts';
import { LEGACY_TIMEFRAMES } from './test/legacy.ts';

function tf(count: number, unit: TimeUnit): Timeframe {
  const result = makeTimeframe(count, unit);
  if (!result.ok) throw new Error(`${count} ${unit} is not a timeframe`);
  return result.value;
}

function parseError(text: string): TimeframeParseError | undefined {
  const result = parseTimeframe(text);
  return result.ok ? undefined : result.error;
}

describe('timeframe', () => {
  it('presets_and_legacy_lists_are_in_order_with_their_tokens', () => {
    expect(PRESET_TIMEFRAMES.map(timeframeInterval)).toEqual([
      '1m',
      '5m',
      '15m',
      '30m',
      '1h',
      '4h',
      '8h',
      '12h',
      '1d',
      '1w',
      '1M',
      '1Y',
    ]);
    expect(LEGACY_TIMEFRAMES.map(timeframeInterval)).toEqual(['1h', '1d', '1w', '1M', '3M', '1Y']);
    for (let index = 1; index < PRESET_TIMEFRAMES.length; index += 1) {
      const [shorter, longer] = [PRESET_TIMEFRAMES[index - 1], PRESET_TIMEFRAMES[index]];
      expect(compareTimeframes(shorter ?? '', longer ?? '')).toBeLessThan(0);
    }
    // Every length older builds offered is a chip, but the quarter: it is typed (`3M`) or pinned.
    for (const legacy of LEGACY_TIMEFRAMES) {
      expect(PRESET_TIMEFRAMES.includes(legacy)).toBe(legacy !== '3M');
    }
  });

  it('labels_use_lowercase_minutes_and_hours', () => {
    expect(PRESET_TIMEFRAMES.map(timeframeLabel)).toEqual([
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
    ]);
    expect(tf(22, 'minute')).toBe('22m');
    expect(tf(2, 'day')).toBe('2D');
    expect(tf(24, 'hour')).toBe('24h');
  });

  it('canonical_forms_are_one_value', () => {
    expect(tf(60, 'minute')).toBe('1h');
    expect(tf(1_440, 'minute')).toBe(tf(24, 'hour'));
    expect(tf(12, 'month')).toBe('1Y');
    // A day is a calendar day; 24 hours is not.
    expect(tf(24, 'hour')).not.toBe('1D');
    expect(timeframeParts(tf(90, 'minute')).unit).toBe('minute');
    expect(timeframeParts(tf(120, 'minute')).count).toBe(2);
  });

  it('counts_outside_a_units_limits_are_refused', () => {
    const limits: [TimeUnit, number][] = [
      ['minute', 1_440],
      ['hour', 24],
      ['day', 365],
      ['week', 52],
      ['month', 12],
    ];
    for (const [unit, max] of limits) {
      expect(makeTimeframe(max, unit).ok, `${unit} ${max}`).toBe(true);
      expect(makeTimeframe(max + 1, unit), unit).toEqual({
        ok: false,
        error: { kind: 'out_of_range', unit, max },
      });
      expect(makeTimeframe(0, unit)).toEqual({ ok: false, error: { kind: 'zero' } });
      expect(timeUnitMaxCount(unit)).toBe(max);
    }
  });

  it('parse_reads_every_spelling_of_a_timeframe', () => {
    const cases: [string, Timeframe][] = [
      ['22m', tf(22, 'minute')],
      ['22', tf(22, 'minute')],
      ['  22 m ', tf(22, 'minute')],
      ['60', '1h'],
      ['1440', tf(24, 'hour')],
      ['3h', tf(3, 'hour')],
      ['3H', tf(3, 'hour')],
      ['2D', tf(2, 'day')],
      ['2d', tf(2, 'day')],
      ['1W', '1W'],
      ['1w', '1W'],
      ['1M', '1M'],
      ['3M', '3M'],
      ['12M', '1Y'],
      ['1Y', '1Y'],
      ['1y', '1Y'],
      ['05m', tf(5, 'minute')],
    ];
    for (const [text, expected] of cases) {
      expect(parseTimeframe(text), JSON.stringify(text)).toEqual({ ok: true, value: expected });
    }
  });

  it('parse_reads_the_labels_and_tokens_the_app_has_always_used', () => {
    for (const legacy of ['1H', '1D', '1W', '1M', '3M', '1Y']) {
      const parsed = parseTimeframe(legacy);
      expect(parsed.ok && LEGACY_TIMEFRAMES.includes(parsed.value), legacy).toBe(true);
    }
    for (const timeframe of PRESET_TIMEFRAMES) {
      expect(parseTimeframe(timeframeInterval(timeframe))).toEqual({ ok: true, value: timeframe });
      expect(parseTimeframe(timeframeLabel(timeframe))).toEqual({ ok: true, value: timeframe });
    }
  });

  it('parse_explains_what_is_wrong', () => {
    const cases: [string, TimeframeParseError][] = [
      ['', { kind: 'malformed' }],
      ['   ', { kind: 'malformed' }],
      ['m', { kind: 'malformed' }],
      ['D', { kind: 'malformed' }],
      ['22x', { kind: 'malformed' }],
      ['22min', { kind: 'malformed' }],
      ['2 2m', { kind: 'malformed' }],
      ['-5m', { kind: 'malformed' }],
      ['0', { kind: 'zero' }],
      ['0h', { kind: 'zero' }],
      ['0Y', { kind: 'zero' }],
      ['30s', { kind: 'seconds_unsupported' }],
      ['5S', { kind: 'seconds_unsupported' }],
      ['1441', { kind: 'out_of_range', unit: 'minute', max: 1_440 }],
      ['25h', { kind: 'out_of_range', unit: 'hour', max: 24 }],
      ['366D', { kind: 'out_of_range', unit: 'day', max: 365 }],
      ['53W', { kind: 'out_of_range', unit: 'week', max: 52 }],
      ['13M', { kind: 'out_of_range', unit: 'month', max: 12 }],
      ['99999999999m', { kind: 'out_of_range', unit: 'minute', max: 1_440 }],
      ['2Y', { kind: 'years_unsupported' }],
    ];
    for (const [text, expected] of cases) {
      expect(parseTimeframe(text), JSON.stringify(text)).toEqual({ ok: false, error: expected });
    }
    const message = (text: string) => {
      const error = parseError(text);
      return error === undefined ? undefined : timeframeErrorMessage(error);
    };
    expect(message('1441')).toBe('Minutes go from 1 to 1440');
    expect(message('30s')).toBe("Seconds aren't supported");
    expect(message('0')).toBe("A timeframe can't be zero");
    expect(message('x')).toBe('Type a number and a unit: 22m, 3h, 2D, 1W, 3M');
  });

  it('legacy_values_keep_their_tokens_descriptions_and_lengths', () => {
    const DAY = 86_400_000;
    const expected: [Timeframe, string, string, number][] = [
      ['1h', '1h', 'One-hour candles', 3_600_000],
      ['1D', '1d', 'Daily candles', DAY],
      ['1W', '1w', 'Weekly candles', 7 * DAY],
      ['1M', '1M', 'Monthly candles', 30 * DAY],
      ['3M', '3M', 'Quarterly candles', 91 * DAY],
      ['1Y', '1Y', 'Yearly candles', 365 * DAY],
    ];
    for (const [timeframe, token, description, length] of expected) {
      expect(timeframeInterval(timeframe)).toBe(token);
      expect(timeframeDescription(timeframe)).toBe(description);
      expect(nominalMs(timeframe)).toBe(length);
    }
  });

  it('other_lengths_are_described_generically', () => {
    expect(timeframeDescription(tf(22, 'minute'))).toBe('22-minute candles');
    expect(timeframeDescription('1m')).toBe('One-minute candles');
    expect(timeframeDescription(tf(2, 'day'))).toBe('2-day candles');
    expect(timeframeDescription(tf(3, 'hour'))).toBe('3-hour candles');
    expect(timeframeDescription(tf(2, 'week'))).toBe('2-week candles');
    expect(timeframeDescription(tf(6, 'month'))).toBe('6-month candles');
  });

  it('nominal_lengths_are_exact_to_weeks_and_thirty_days_a_month', () => {
    expect(nominalMs(tf(22, 'minute'))).toBe(22 * 60_000);
    expect(nominalMs(tf(24, 'hour'))).toBe(86_400_000);
    expect(nominalMs(tf(2, 'week'))).toBe(14 * 86_400_000);
    expect(nominalMs(tf(2, 'month'))).toBe(60 * 86_400_000);
  });

  it('timeframes_order_by_length_then_unit', () => {
    const mixed = [
      '1Y',
      tf(22, 'minute'),
      '1D',
      tf(24, 'hour'),
      '1m',
      tf(2, 'day'),
      tf(7, 'day'),
      '1W',
    ];
    mixed.sort(compareTimeframes);
    expect(mixed.map(timeframeLabel)).toEqual(['1m', '22m', '24h', '1D', '2D', '7D', '1W', '1Y']);
  });

  it('sections_group_by_unit', () => {
    expect(timeframeSection('5m')).toBe('minutes');
    expect(timeframeSection('4h')).toBe('hours');
    for (const timeframe of ['1D', '1W', '1Y']) {
      expect(timeframeSection(timeframe)).toBe('days_and_up');
    }
    expect(isIntraday('4h') && isIntraday('1m')).toBe(true);
    expect(isIntraday('1D')).toBe(false);
  });
});

describe('timeframe properties', () => {
  const anyCount = fc.integer({ min: -10, max: 1_500 });
  const anyUnit = fc.constantFrom(...TIME_UNITS);

  it('parses its own label and interval back to itself', () => {
    fc.assert(
      fc.property(canonicalTimeframe(), (timeframe) => {
        expect(timeframeLabel(timeframe)).toBe(timeframe);
        expect(parseTimeframe(timeframe)).toEqual({ ok: true, value: timeframe });
        expect(parseTimeframe(timeframeInterval(timeframe))).toEqual({
          ok: true,
          value: timeframe,
        });
      }),
    );
  });

  it('makes only the protocol’s canonical text, and its parts make it again', () => {
    fc.assert(
      fc.property(anyCount, anyUnit, (count, unit) => {
        const result = makeTimeframe(count, unit);
        const valid = count >= 1 && count <= timeUnitMaxCount(unit);
        expect(result.ok).toBe(valid);
        if (!result.ok) return;
        expect(result.value).toMatch(TIMEFRAME_PATTERN);
        const parts = timeframeParts(result.value);
        expect(makeTimeframe(parts.count, parts.unit)).toEqual(result);
        expect(nominalMs(result.value)).toBe(nominalMs(`${count}${unitLetter(unit)}`));
      }),
    );
  });

  it('orders by nominal length, and equal text only compares equal', () => {
    fc.assert(
      fc.property(canonicalTimeframe(), canonicalTimeframe(), (a, b) => {
        const order = compareTimeframes(a, b);
        expect(Math.sign(order) + Math.sign(compareTimeframes(b, a))).toBe(0);
        expect(order === 0).toBe(a === b);
        if (nominalMs(a) < nominalMs(b)) expect(order).toBeLessThan(0);
      }),
    );
  });
});

function unitLetter(unit: TimeUnit): string {
  return { minute: 'm', hour: 'h', day: 'D', week: 'W', month: 'M' }[unit];
}
