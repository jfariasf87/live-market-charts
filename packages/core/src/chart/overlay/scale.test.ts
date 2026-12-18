// Ported from DegenView src/model/overlay/scale.rs (GPL-3.0-only).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { display } from '../scale/index.ts';
import {
  baseline,
  legendValue,
  OVERLAY_MAIN_SCALE,
  type OverlayMappingInput,
  OWN_MARGIN,
  overlayMappings,
  ownFitFraction,
  ownFitOf,
  rebase,
  rebasedValue,
} from './index.ts';

describe('overlay — scale', () => {
  it('the_baseline_is_the_first_usable_visible_value', () => {
    expect(baseline([null, 4, 5])).toBe(4);
    expect(baseline([null, Number.NaN, 0, -1])).toBeNull();
    expect(baseline([])).toBeNull();
  });

  it('the_baseline_moves_with_the_window', () => {
    const values = [10, 20, 40];
    expect(baseline(values.slice(0))).toBe(10);
    expect(baseline(values.slice(1))).toBe(20);
  });

  it('rebasing_puts_the_baseline_at_the_reference_and_keeps_ratios', () => {
    // BTC at 100_000 against DOGE at 0.2: both start at the main reference, a doubling reads as a
    // doubling.
    const reference = 100_000;
    expect(rebase(0.2, 0.2, reference)).toBe(reference);
    expect(rebase(0.4, 0.2, reference)).toBe(200_000);
    expect(rebase(0.1, 0.2, reference)).toBe(50_000);
  });

  it('a_rebased_overlay_reads_as_percent_on_the_percent_axis', () => {
    const reference = 4_000;
    const base = 0.2;
    const rebased = rebase(0.25, base, reference);
    // The axis computes change from the reference; it must equal the overlay's own change.
    const axis = display('percent', reference, rebased);
    expect(axis).toBeDefined();
    expect(Math.abs((axis as number) - 25)).toBeLessThan(1e-9);
    const indexed = display('indexed_to_100', reference, rebased);
    expect(indexed).toBeDefined();
    expect(Math.abs((indexed as number) - 125)).toBeLessThan(1e-9);
  });

  it('the_legend_reads_the_overlays_own_change_in_relative_modes', () => {
    const value = legendValue('percent', 50, 60);
    expect(Math.abs(value - 20)).toBeLessThan(1e-9);
    expect(Math.abs(legendValue('indexed_to_100', 50, 60) - 120)).toBeLessThan(1e-9);
    expect(legendValue('regular', 50, 60)).toBe(60);
    expect(legendValue('logarithmic', 50, 60)).toBe(60);
    // No baseline: the real price rather than nothing.
    expect(legendValue('percent', null, 60)).toBe(60);
  });

  it('an_own_fit_spans_the_group_and_leaves_a_margin', () => {
    const a = [10, null, 30];
    const b = [20, 50];
    const fit = ownFitOf([a, b]);
    expect(fit).toEqual({ low: 10, high: 50 });
    expect(
      Math.abs(ownFitFraction(fit as { low: number; high: number }, 10) - OWN_MARGIN),
    ).toBeLessThan(1e-12);
    expect(
      Math.abs(ownFitFraction(fit as { low: number; high: number }, 50) - (1 - OWN_MARGIN)),
    ).toBeLessThan(1e-12);
    expect(Math.abs(ownFitFraction(fit as { low: number; high: number }, 30) - 0.5)).toBeLessThan(
      1e-12,
    );
  });

  it('a_flat_or_empty_group_does_not_divide_by_zero', () => {
    const flat = [7, 7];
    const fit = ownFitOf([flat]);
    expect(fit).not.toBeNull();
    expect((fit as { low: number; high: number }).high).toBeGreaterThan(
      (fit as { low: number; high: number }).low,
    );
    expect(Math.abs(ownFitFraction(fit as { low: number; high: number }, 7) - 0.5)).toBeLessThan(
      1e-9,
    );
    expect(ownFitOf([[null, null]])).toBeNull();
    expect(ownFitOf([])).toBeNull();
    expect(ownFitOf([[Number.NaN]])).toBeNull();
  });

  it('magnitudes_far_apart_fit_the_same_height', () => {
    const btc = [90_000, 110_000];
    const doge = [0.18, 0.22];
    const a = ownFitOf([btc]);
    const b = ownFitOf([doge]);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(
      Math.abs(
        ownFitFraction(a as { low: number; high: number }, 110_000) -
          ownFitFraction(b as { low: number; high: number }, 0.22),
      ),
    ).toBeLessThan(1e-9);
  });

  it('main_overlays_get_their_own_baseline_and_own_groups_share_a_fit', () => {
    const a = [null, 10, 20];
    const b = [4, 8, null];
    const c = [1000, 2000, null];
    const items: OverlayMappingInput[] = [
      { scale: OVERLAY_MAIN_SCALE, values: a },
      { scale: { kind: 'own', group: '7' }, values: b },
      { scale: { kind: 'own', group: '7' }, values: c },
      { scale: OVERLAY_MAIN_SCALE, values: [null, null, null] },
    ];
    const mapped = overlayMappings(items, 100);
    expect(mapped[0]).toEqual({ kind: 'main', baseline: 10, reference: 100 });
    expect(mapped[1]?.kind).toBe('own');
    expect(mapped[2]?.kind).toBe('own');
    expect(mapped[1]).toEqual(mapped[2]);
    if (mapped[1]?.kind === 'own') {
      expect([mapped[1].fit.low, mapped[1].fit.high]).toEqual([4, 2000]);
    }
    expect(mapped[3]).toEqual({ kind: 'unmapped' });
    expect(rebasedValue(mapped[0] as (typeof mapped)[number], 20)).toBe(200);
    expect(rebasedValue(mapped[3] as (typeof mapped)[number], 20)).toBeNull();
  });

  it('without_a_reference_price_a_main_overlay_is_not_drawn', () => {
    const items: OverlayMappingInput[] = [{ scale: OVERLAY_MAIN_SCALE, values: [1] }];
    expect(overlayMappings(items, null)).toEqual([{ kind: 'unmapped' }]);
    expect(overlayMappings(items, 0)).toEqual([{ kind: 'unmapped' }]);
    expect(overlayMappings(items, Number.NaN)).toEqual([{ kind: 'unmapped' }]);
  });
});

describe('overlay — scale properties', () => {
  it('rebased percent change matches overlay own percent change for any positive prices', () => {
    const price = fc.double({ min: 1e-4, max: 1e6, noNaN: true, noDefaultInfinity: true });
    fc.assert(
      fc.property(price, price, price, (base, value, reference) => {
        const rebased = rebase(value, base, reference);
        const onAxis = display('percent', reference, rebased);
        const own = display('percent', base, value);
        if (onAxis === undefined || own === undefined) {
          return false;
        }
        const scale = Math.max(Math.abs(onAxis), Math.abs(own), 1);
        return Math.abs(onAxis - own) <= 1e-9 * scale;
      }),
      { numRuns: 300 },
    );
  });

  it('ownFitFraction maps every finite input value inside [OWN_MARGIN, 1 - OWN_MARGIN]', () => {
    const finite = fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true });
    fc.assert(
      fc.property(
        fc.array(fc.array(fc.option(finite, { nil: null }), { minLength: 1, maxLength: 15 }), {
          minLength: 1,
          maxLength: 5,
        }),
        (groups) => {
          const allFinite = groups.flat().filter((v): v is number => v !== null);
          const fit = ownFitOf(groups);
          if (allFinite.length === 0) {
            return fit === null;
          }
          if (fit === null || !(fit.high > fit.low)) {
            return false;
          }
          return allFinite.every((value) => {
            const frac = ownFitFraction(fit, value);
            return frac >= OWN_MARGIN - 1e-12 && frac <= 1 - OWN_MARGIN + 1e-12;
          });
        },
      ),
      { numRuns: 200 },
    );
  });
});
