// Ported from DegenView src/model/chart/price_scale.rs (GPL-3.0-only).
import { PRICE_SCALE_MODES, type PriceScaleMode } from '@md/protocol/layout';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  canDrawLogarithmic,
  display,
  formatRelative,
  fromDisplay,
  isLogarithmic,
  isRelative,
  PRICE_SCALE_MODE_LABEL,
  priceScaleModeFromLogFlag,
  priceScaleModeFromName,
  referenceFrom,
  toggled,
} from './index.ts';

const RELATIVE: readonly PriceScaleMode[] = ['percent', 'indexed_to_100'];

function close(left: number, right: number): boolean {
  return Math.abs(left - right) < 1e-9 * Math.max(Math.abs(left), Math.abs(right), 1);
}

/** `display` where the Rust test unwraps it. */
function shown(mode: PriceScaleMode, reference: number | undefined, price: number): number {
  const value = display(mode, reference, price);
  if (value === undefined) {
    throw new Error(`${mode} ref ${reference} price ${price} reads nothing`);
  }
  return value;
}

function back(mode: PriceScaleMode, reference: number | undefined, value: number): number {
  const price = fromDisplay(mode, reference, value);
  if (price === undefined) {
    throw new Error(`${mode} ref ${reference} value ${value} stands for nothing`);
  }
  return price;
}

function tag(mode: PriceScaleMode, value: number): string {
  return formatRelative(mode, value, undefined);
}

describe('price_scale', () => {
  it('percent_reads_the_change_from_the_reference', () => {
    const at = (price: number) => shown('percent', 200, price);
    expect(close(at(200), 0)).toBe(true);
    expect(close(at(220), 10)).toBe(true);
    expect(close(at(180), -10)).toBe(true);
    expect(close(at(250), 25)).toBe(true);
    expect(close(at(0), -100)).toBe(true);
  });

  it('indexed_is_percent_plus_a_hundred_and_not_the_same_number', () => {
    const at = (price: number) => shown('indexed_to_100', 200, price);
    expect(close(at(200), 100)).toBe(true);
    expect(close(at(180), 90)).toBe(true);
    expect(close(at(220), 110)).toBe(true);
    expect(close(at(250), 125)).toBe(true);
    // The same price: +10 percent, 110 indexed.
    expect(display('percent', 200, 220)).not.toBe(display('indexed_to_100', 200, 220));
  });

  it('a_negative_reference_still_reads_a_rise_as_positive', () => {
    const rise = shown('percent', -50, -25);
    expect(close(rise, 50), `-50 to -25 is a rise of half the reference: ${rise}`).toBe(true);
    const fall = shown('percent', -50, -75);
    expect(close(fall, -50)).toBe(true);
  });

  it('the_inverse_returns_the_price_for_every_mode', () => {
    for (const mode of PRICE_SCALE_MODES) {
      for (const reference of [200, 0.0031, -40]) {
        for (const price of [-75, 0, 0.0031, 180, 200, 12_345.678]) {
          const value = shown(mode, reference, price);
          const returned = back(mode, reference, value);
          expect(
            close(returned, price),
            `${mode} ref ${reference} price ${price}: ${returned}`,
          ).toBe(true);
        }
      }
    }
    // And by hand, not through `display`: 110 indexed to a reference of 200 is 220.
    expect(close(back('indexed_to_100', 200, 110), 220)).toBe(true);
    expect(close(back('percent', 200, -10), 180)).toBe(true);
  });

  it('regular_and_logarithmic_read_the_price_whatever_the_reference', () => {
    for (const mode of ['regular', 'logarithmic'] as const) {
      expect(display(mode, undefined, -3.5)).toBe(-3.5);
      expect(display(mode, 10, 0)).toBe(0);
      expect(fromDisplay(mode, undefined, 42)).toBe(42);
    }
  });

  it('a_relative_mode_without_a_reference_shows_nothing', () => {
    for (const mode of RELATIVE) {
      expect(display(mode, undefined, 100)).toBeUndefined();
      expect(fromDisplay(mode, undefined, 100)).toBeUndefined();
    }
  });

  it('no_reference_comes_from_nothing_or_zero_or_a_non_number', () => {
    expect(referenceFrom(200)).toBe(200);
    expect(referenceFrom(-3)).toBe(-3);
    for (const bad of [0, -0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(referenceFrom(bad), String(bad)).toBeUndefined();
    }
  });

  it('an_overflowing_value_is_refused_and_never_infinite', () => {
    expect(display('percent', 1e-300, 1e300)).toBeUndefined();
    expect(display('percent', 200, Number.NaN)).toBeUndefined();
    expect(fromDisplay('percent', 1e300, 1e300)).toBeUndefined();
  });

  it('a_logarithm_needs_a_positive_floor', () => {
    expect(canDrawLogarithmic(0.0000001)).toBe(true);
    for (const low of [0, -1, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(canDrawLogarithmic(low), String(low)).toBe(false);
    }
  });

  it('percent_labels_carry_their_sign_and_never_read_minus_zero', () => {
    const tick = (value: number, step: number) => formatRelative('percent', value, step);
    expect(tick(10, 10)).toBe('+10%');
    expect(tick(-20, 10)).toBe('-20%');
    expect(tick(0, 10)).toBe('0%');
    expect(tick(-0, 10)).toBe('0%');
    expect(tick(-0.0000001, 10)).toBe('0%');
    expect(tick(2.5, 2.5)).toBe('+2.5%');
    expect(tick(0.25, 0.25)).toBe('+0.25%');
    expect(tick(1_250, 250)).toBe('+1,250%');
    expect(tag('percent', 12.3456)).toBe('+12.35%');
    expect(tag('percent', -0.001)).toBe('0%');
  });

  it('index_labels_are_plain_numbers', () => {
    const tick = (value: number, step: number) => formatRelative('indexed_to_100', value, step);
    expect(tick(100, 10)).toBe('100');
    expect(tick(90, 10)).toBe('90');
    expect(tick(112.5, 2.5)).toBe('112.5');
    expect(tick(12_000, 1_000)).toBe('12,000');
    expect(tick(-5, 5)).toBe('-5');
    expect(tag('indexed_to_100', 110)).toBe('110.00');
  });

  it('a_label_of_something_that_is_not_a_number_is_a_dash', () => {
    for (const mode of RELATIVE) {
      expect(formatRelative(mode, Number.NaN, undefined)).toBe('—');
      expect(formatRelative(mode, Number.POSITIVE_INFINITY, 1)).toBe('—');
    }
  });

  it('a_shortcut_for_the_active_mode_goes_back_to_regular', () => {
    const log: PriceScaleMode = 'logarithmic';
    expect(toggled('regular', log)).toBe(log);
    expect(toggled(log, log)).toBe('regular');
    expect(toggled('percent', log)).toBe(log);
    expect(toggled(log, 'percent')).toBe('percent');
  });

  it('the_legacy_log_flag_maps_to_the_two_modes_it_could_mean', () => {
    expect(priceScaleModeFromLogFlag(true)).toBe('logarithmic');
    expect(priceScaleModeFromLogFlag(false)).toBe('regular');
  });

  it('modes_are_stored_by_name_and_an_unknown_name_is_regular', () => {
    // The protocol's `PriceScaleMode` is the stored name itself; reading one back is
    // `priceScaleModeFromName`, which is what DegenView's `Deserialize` does.
    for (const mode of PRICE_SCALE_MODES) {
      const text = JSON.stringify(mode);
      expect(priceScaleModeFromName(JSON.parse(text) as string)).toBe(mode);
    }
    expect(JSON.stringify('indexed_to_100' satisfies PriceScaleMode)).toBe('"indexed_to_100"');
    const future = priceScaleModeFromName(JSON.parse('"inverted_percent"') as string);
    expect(future).toBe('regular');
  });

  it('exactly_one_mode_is_logarithmic_and_two_are_relative', () => {
    const logs = PRICE_SCALE_MODES.filter(isLogarithmic).length;
    const relative = PRICE_SCALE_MODES.filter(isRelative).length;
    expect([logs, relative]).toEqual([1, 2]);
    expect(PRICE_SCALE_MODES.every((mode) => !(isLogarithmic(mode) && isRelative(mode)))).toBe(
      true,
    );
  });
});

describe('price_scale, beyond the Rust suite', () => {
  it('names the four modes in menu order', () => {
    expect(PRICE_SCALE_MODES.map((mode) => PRICE_SCALE_MODE_LABEL[mode])).toEqual([
      'Regular',
      'Percent',
      'Indexed to 100',
      'Logarithmic',
    ]);
  });

  const price = fc.double({ min: -1e9, max: 1e9, noNaN: true });
  const reference = fc
    .double({ min: -1e9, max: 1e9, noNaN: true })
    .filter((value) => Math.abs(value) >= 1e-6);

  it('returns every price it reads, in every mode', () => {
    fc.assert(
      fc.property(fc.constantFrom(...PRICE_SCALE_MODES), reference, price, (mode, ref, p) => {
        const value = shown(mode, ref, p);
        const returned = back(mode, ref, value);
        // The map is linear, so the error is relative to the larger of the price and reference.
        const scale = Math.max(Math.abs(p), Math.abs(ref), 1);
        expect(Math.abs(returned - p)).toBeLessThanOrEqual(1e-9 * scale);
      }),
      { numRuns: 2000 },
    );
  });

  it('signs a percentage exactly when it is not zero, and mirrors it for a fall', () => {
    const value = fc.double({ min: -1e6, max: 1e6, noNaN: true });
    const step = fc.option(fc.constantFrom(0.01, 0.25, 0.5, 1, 2.5, 10, 250), { nil: undefined });
    fc.assert(
      fc.property(value, step, (v, s) => {
        const up = formatRelative('percent', Math.abs(v), s);
        const down = formatRelative('percent', -Math.abs(v), s);
        expect(up).toMatch(/^(0%|\+[0-9,.]*[1-9][0-9,.]*%)$/);
        expect(down).toBe(up === '0%' ? '0%' : `-${up.slice(1)}`);
      }),
      { numRuns: 2000 },
    );
  });
});
