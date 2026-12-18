// Ported from DegenView src/pine_studio/inputs.rs (tests) (GPL-3.0-only).
// The Pine Studio's preview cache and its Swift import are W-06's, not the chart's: the tests
// `the_cache_round_trips_and_forgets_empty_maps` and
// `swift_inputs_are_read_and_never_replace_existing_values` are not ported here.
import type { StoredInput } from '@md/protocol/base';
import type { InputDefinition } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { testEngine } from '../pine-runtime/testing.ts';
import {
  applyEdit,
  floatBounds,
  formatTime,
  groups,
  intBounds,
  menuIsCapped,
  optionTitles,
  packedColor,
  parseDecimal,
  parseInteger,
  parseTime,
  pruneValues,
  SOURCES,
  sessionIsValid,
  TIMEFRAMES,
  wellColor,
} from './inputs.ts';

/** DegenView's `def(id, kind, default, group)`. */
function def(
  id: string,
  kind: InputDefinition['kind'],
  defaultValue: StoredInput,
  group: string | null = null,
): InputDefinition {
  return {
    id,
    kind,
    control: 'standard',
    defaultValue,
    title: null,
    tooltip: null,
    group,
    inline: null,
    confirm: false,
    minValue: null,
    maxValue: null,
    step: null,
    options: null,
    optionTitles: null,
    hasActiveCondition: false,
  };
}

function floatInput(value: number, min: number | null, step: number | null): InputDefinition {
  return { ...def('mult', 'float', { kind: 'float', value }), minValue: min, step };
}

/** UTC, as DegenView's tests read the time zone. */
const UTC = () => 0;

describe('inputs (pine_studio/inputs.rs)', () => {
  it('groups_keep_first_appearance_order', () => {
    const inputs = [
      def('a', 'int', { kind: 'int', value: 1 }, 'B'),
      def('b', 'int', { kind: 'int', value: 1 }),
      def('c', 'int', { kind: 'int', value: 1 }, 'B'),
      def('d', 'int', { kind: 'int', value: 1 }, 'A'),
    ];
    expect(groups(inputs).map((group) => group.title)).toEqual(['B', null, 'A']);
    expect(groups(inputs)[0]?.inputs).toHaveLength(2);
  });

  it('option_titles_fall_back_to_the_value_and_long_titles_cap_the_menu', () => {
    const input: InputDefinition = {
      ...def('m', 'string', { kind: 'string', value: 'a' }),
      options: [
        { kind: 'string', value: 'a' },
        { kind: 'string', value: 'b' },
      ],
      optionTitles: null,
    };
    const titled = { ...input, optionTitles: ['Alpha', 'b'] };
    expect(optionTitles(titled).map((each) => [each.value.value, each.title])).toEqual([
      ['a', 'Alpha'],
      ['b', 'b'],
    ]);
    expect(optionTitles(input).map((each) => each.title)).toEqual(['a', 'b']);
    expect(menuIsCapped(['short'])).toBe(false);
    expect(menuIsCapped(['x'.repeat(21)])).toBe(true);
  });

  it('values_for_removed_or_retyped_inputs_are_pruned', () => {
    const inputs = [def('len', 'int', { kind: 'int', value: 1 })];
    const values = { len: { kind: 'int', value: 9 }, gone: { kind: 'int', value: 1 } } as const;
    expect(Object.keys(pruneValues(values, inputs))).toEqual(['len']);
    expect(pruneValues({ len: { kind: 'float', value: 1 } }, inputs)).toEqual({});
  });

  it('typed_integers_parse_whole_numbers_only', () => {
    expect(parseInteger('14')).toBe(14);
    expect(parseInteger('  -3 ')).toBe(-3);
    expect(parseInteger('+7')).toBe(7);
    expect(parseInteger('20.0')).toBe(20);
    expect(parseInteger('1.5')).toBeNull();
    expect(parseInteger('')).toBeNull();
    expect(parseInteger('-')).toBeNull();
    expect(parseInteger('abc')).toBeNull();
    expect(parseInteger('NaN')).toBeNull();
    expect(parseInteger('1e30')).toBeNull();
  });

  it('integer_bounds_clamp_to_the_declared_limits_only', () => {
    const input = def('len', 'int', { kind: 'int', value: 14 });
    const open = intBounds(input);
    expect(open.clamp(1_000_000)).toBe(1_000_000);
    expect(open.clamp(-40)).toBe(-40);
    expect(open.hint()).toBeNull();
    expect(open.step).toBe(1);
    const bounded = intBounds({ ...input, minValue: 2, maxValue: 200, step: 5 });
    expect(bounded.clamp(0)).toBe(2);
    expect(bounded.clamp(999)).toBe(200);
    expect(bounded.contains(2) && bounded.contains(200) && !bounded.contains(201)).toBe(true);
    expect(bounded.hint()).toBe('2 to 200');
    expect(bounded.step).toBe(5);
  });

  it('typed_floats_take_a_comma_and_reject_non_numbers', () => {
    expect(parseDecimal('2.75')).toBe(2.75);
    expect(parseDecimal(' 2,75 ')).toBe(2.75);
    expect(parseDecimal('-0.5')).toBe(-0.5);
    expect(parseDecimal('3')).toBe(3);
    for (const bad of ['', '-', 'abc', 'NaN', 'inf', '-infinity', '1.2.3']) {
      expect(parseDecimal(bad)).toBeNull();
    }
  });

  it('a_float_steps_by_its_declared_step_else_its_default_s_last_decimal', () => {
    const step = (value: number, declared: number | null) =>
      floatBounds(floatInput(value, null, declared)).step;
    expect(step(2, 0.5)).toBe(0.5);
    expect(step(0.5, null)).toBeCloseTo(0.1, 15);
    expect(step(0.05, null)).toBeCloseTo(0.01, 15);
    expect(step(2, null)).toBe(1);
    expect(step(2, 0)).toBe(1);
    expect(step(2, Number.NaN)).toBe(1);
  });

  it('float_arrows_do_not_drift_and_move_relative_to_the_value', () => {
    const bounds = floatBounds(floatInput(0.1, null, null));
    const up = (value: number) => bounds.nudge(value, 'up', 'normal');
    expect(up(0.2)).toBe(0.3);
    expect(up(0.7)).toBe(0.8);
    expect(bounds.nudge(0.3, 'down', 'normal')).toBe(0.2);
    expect(bounds.nudge(0.3, 'up', 'coarse')).toBe(1.3);
    expect(bounds.nudge(0.3, 'up', 'fine')).toBe(0.31);
    // A typed value off the step's grid is moved by the step, not snapped to the grid.
    const half = floatBounds(floatInput(2, null, 0.5));
    expect(half.nudge(2.37, 'up', 'normal')).toBe(2.87);
    // The finer of the two resolutions is kept.
    expect(half.nudge(2.375, 'up', 'normal')).toBe(2.875);
  });

  it('a_float_always_shows_a_decimal_part_and_the_steps_places', () => {
    const shown = (value: number, fallback: number, step: number | null) =>
      floatBounds(floatInput(fallback, null, step)).format(value);
    expect(shown(2, 2, 0.1)).toBe('2.0');
    expect(shown(2, 2, null)).toBe('2.0');
    expect(shown(2.5, 2, 0.5)).toBe('2.5');
    expect(shown(2, 2, 0.05)).toBe('2.00');
    expect(shown(2.1, 2, 0.05)).toBe('2.10');
    expect(shown(0.125, 2, 0.1)).toBe('0.125');
    expect(shown(-3, 2, 0.1)).toBe('-3.0');
    expect(shown(0, 0.5, null)).toBe('0.0');
    expect(shown(1.0e-12, 2, null)).toBe('0.000000000001');
    // What is shown reads back as the same number.
    const bounds = floatBounds(floatInput(2, null, 0.05));
    for (const value of [2, 2.05, -0.5, 0.125, 1234.5]) {
      expect(bounds.parse(bounds.format(value))).toBe(value);
    }
  });

  it('float_limits_clamp_and_the_arrows_stop_at_them', () => {
    const input = { ...floatInput(2, 0.5, 0.5), maxValue: 4 };
    const bounds = floatBounds(input);
    expect(bounds.nudge(0.5, 'down', 'normal')).toBe(0.5);
    expect(bounds.nudge(4, 'up', 'normal')).toBe(4);
    expect(bounds.nudge(3, 'up', 'coarse')).toBe(4);
    expect(bounds.contains(0.5) && bounds.contains(4) && !bounds.contains(4.1)).toBe(true);
    expect(bounds.clamp(0.1)).toBe(0.5);
    expect(bounds.hint()).toBe('0.5 to 4');
    expect(floatBounds(floatInput(2, null, null)).hint()).toBeNull();
  });

  it('integer_arrows_scale_with_the_stride', () => {
    const input = { ...def('len', 'int', { kind: 'int', value: 14 }), minValue: 1, step: 2 };
    const bounds = intBounds(input);
    expect(bounds.nudge(14, 'up', 'normal')).toBe(16);
    expect(bounds.nudge(14, 'up', 'coarse')).toBe(34);
    expect(bounds.nudge(14, 'up', 'fine')).toBe(16);
    expect(bounds.nudge(3, 'down', 'coarse')).toBe(1);
    expect(bounds.nudge(Number.MAX_SAFE_INTEGER, 'up', 'coarse')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('time_text_round_trips', () => {
    const ms = parseTime('2024-03-09 14:30', UTC);
    expect(ms).not.toBeNull();
    expect(formatTime(ms ?? 0, UTC)).toBe('2024-03-09 14:30');
    expect(parseTime('1970-01-01 00:00', UTC)).toBe(0);
    expect(parseTime('2024-13-01 00:00', UTC)).toBeNull();
    expect(parseTime('nonsense', UTC)).toBeNull();
    // Another zone moves the instant, not the text.
    const east = () => 60;
    expect(parseTime('1970-01-01 01:00', east)).toBe(0);
    expect(formatTime(0, east)).toBe('1970-01-01 01:00');
  });

  it('rgba_converts_both_ways', () => {
    expect(packedColor(wellColor(0x112233ff), 0xff)).toBe(0x112233ff);
    // The well holds no alpha: the colour's own is kept beside it.
    expect(wellColor(0x11223380)).toBe('#112233');
    expect(packedColor('#112233', 0x80)).toBe(0x11223380);
  });

  it('a_value_equal_to_the_default_is_no_override', () => {
    const inputs = [def('len', 'int', { kind: 'int', value: 14 })];
    let values = applyEdit({}, inputs, {
      kind: 'set',
      id: 'len',
      value: { kind: 'int', value: 30 },
    });
    expect(values.len).toEqual({ kind: 'int', value: 30 });
    values = applyEdit(values, inputs, {
      kind: 'set',
      id: 'len',
      value: { kind: 'int', value: 14 },
    });
    expect(values).toEqual({});
    values = applyEdit(values, inputs, {
      kind: 'set',
      id: 'len',
      value: { kind: 'int', value: 5 },
    });
    expect(applyEdit(values, inputs, { kind: 'reset' })).toEqual({});
  });

  it('a_session_input_is_valid_when_pine_can_read_it', () => {
    for (const text of ['', '0930-1600', '0930-1600:23456', '24x7', '1800-0600']) {
      expect(sessionIsValid(text)).toBe(true);
    }
    for (const text of ['nine to five', '0930', '2500-1600', '0930-1600:9']) {
      expect(sessionIsValid(text)).toBe(false);
    }
  });

  it('the_standard_timeframes_are_pine_strings_and_none_repeats', async () => {
    const stored = TIMEFRAMES.map(([value]) => value);
    // Each is one Pine reads: a script asking for it compiles cleanly.
    const { engine } = await testEngine();
    for (const text of stored.filter((value) => value !== '')) {
      const compiled = await engine.compile(
        `//@version=6\nindicator("T")\nplot(request.security(syminfo.tickerid, "${text}", close))\n`,
      );
      expect(compiled.diagnostics.filter((each) => each.severity === 'error')).toEqual([]);
    }
    expect(new Set(stored).size).toBe(stored.length);
    // The chart's own is first, so it is what an empty value shows.
    expect(TIMEFRAMES[0]).toEqual(['', 'Chart']);
  });

  it('every_source_input_offers_resolves_as_a_series', async () => {
    const { engine } = await testEngine();
    for (const name of SOURCES) {
      const compiled = await engine.compile(`//@version=6\nindicator("S")\nplot(${name})\n`);
      expect(compiled.diagnostics.filter((each) => each.severity === 'error')).toEqual([]);
    }
  });
});
