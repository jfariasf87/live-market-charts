// Ported from DegenView src/model/drawings/tool.rs (`MagnetMode`) and
// src/ui/drawing/layer/snap.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import {
  invertMagnetMode,
  type MagnetBar,
  magnetModeLabel,
  nearestBarIndex,
  nextMagnetMode,
  snapToBar,
  WEAK_MAGNET_RADIUS,
} from './index.ts';

const BAR: MagnetBar = {
  openTime: 1_700_000_000_000,
  open: 100,
  high: 120,
  low: 80,
  close: 110,
};

// Simple linear scale: higher price -> smaller y (2 px per price unit).
const priceToY = (price: number): number => (200 - price) * 2;
// open -> y=200, high -> y=160, low -> y=240, close -> y=180

describe('drawing/magnet (DegenView tool.rs & snap.rs)', () => {
  it('the_magnet_cycles_and_the_invert_key_flips_it', () => {
    expect(nextMagnetMode('off')).toBe('weak');
    expect(nextMagnetMode('weak')).toBe('strong');
    expect(nextMagnetMode('strong')).toBe('off');
    expect(invertMagnetMode('off', false)).toBe('off');
    expect(invertMagnetMode('off', true)).toBe('weak');
    expect(invertMagnetMode('strong', true)).toBe('off');
    expect(invertMagnetMode('weak', false)).toBe('weak');
  });

  it('holding the invert key turns a weak magnet off, and each mode has its label', () => {
    expect(invertMagnetMode('weak', true)).toBe('off');
    expect(magnetModeLabel('off')).toBe('Magnet off');
    expect(magnetModeLabel('weak')).toBe('Weak magnet');
    expect(magnetModeLabel('strong')).toBe('Strong magnet');
  });

  it('returns undefined when magnet is off or coordinates are non-finite', () => {
    expect(snapToBar({ x: 50, y: 180 }, BAR, { barX: 50, priceToY, mode: 'off' })).toBeUndefined();
    expect(
      snapToBar({ x: Number.NaN, y: 180 }, BAR, { barX: 50, priceToY, mode: 'strong' }),
    ).toBeUndefined();
    expect(
      snapToBar({ x: 50, y: Number.POSITIVE_INFINITY }, BAR, {
        barX: 50,
        priceToY,
        mode: 'strong',
      }),
    ).toBeUndefined();
    expect(
      snapToBar({ x: 50, y: 180 }, BAR, { barX: Number.NaN, priceToY, mode: 'weak' }),
    ).toBeUndefined();
  });

  it('strong mode snaps to the nearest of open, high, low, close regardless of distance', () => {
    // Nearest to high (y=160), even 500 px away horizontally and vertically.
    expect(snapToBar({ x: 550, y: 10 }, BAR, { barX: 50, priceToY, mode: 'strong' })).toEqual({
      time: BAR.openTime,
      price: 120,
    });
    // Nearest to close (y=180).
    expect(snapToBar({ x: 50, y: 182 }, BAR, { barX: 50, priceToY, mode: 'strong' })).toEqual({
      time: BAR.openTime,
      price: 110,
    });
    // Nearest to open (y=200).
    expect(snapToBar({ x: 50, y: 199 }, BAR, { barX: 50, priceToY, mode: 'strong' })).toEqual({
      time: BAR.openTime,
      price: 100,
    });
    // Nearest to low (y=240).
    expect(snapToBar({ x: 50, y: 400 }, BAR, { barX: 50, priceToY, mode: 'strong' })).toEqual({
      time: BAR.openTime,
      price: 80,
    });
  });

  it('weak mode snaps only within Euclidean radius (default 20 px) of (barX, snappedY)', () => {
    // Exactly at distance 20 px horizontally from close (50, 180): snaps.
    expect(
      snapToBar({ x: 50 + WEAK_MAGNET_RADIUS, y: 180 }, BAR, {
        barX: 50,
        priceToY,
        mode: 'weak',
      }),
    ).toEqual({ time: BAR.openTime, price: 110 });
    // Slightly past 20 px: stays where it is.
    expect(
      snapToBar({ x: 50 + WEAK_MAGNET_RADIUS + 0.1, y: 180 }, BAR, {
        barX: 50,
        priceToY,
        mode: 'weak',
      }),
    ).toBeUndefined();
    // Diagonal distance 12-16-20 (exactly 20 px) from open (50, 200): snaps.
    expect(snapToBar({ x: 62, y: 216 }, BAR, { barX: 50, priceToY, mode: 'weak' })).toEqual({
      time: BAR.openTime,
      price: 100,
    });
    // Diagonal distance > 20 px (dx=15, dy=15 -> ~21.21 px): does not snap.
    expect(snapToBar({ x: 65, y: 215 }, BAR, { barX: 50, priceToY, mode: 'weak' })).toBeUndefined();
  });

  it('skips non-finite OHLC prices or projections and breaks exact ties in OHLC order', () => {
    const partialBar: MagnetBar = {
      openTime: BAR.openTime,
      open: Number.NaN,
      high: 120,
      low: Number.NEGATIVE_INFINITY,
      close: 110,
    };
    expect(
      snapToBar({ x: 50, y: 200 }, partialBar, { barX: 50, priceToY, mode: 'strong' }),
    ).toEqual({ time: BAR.openTime, price: 110 });
    // All projections non-finite -> undefined.
    expect(
      snapToBar({ x: 50, y: 200 }, BAR, {
        barX: 50,
        priceToY: () => Number.NaN,
        mode: 'strong',
      }),
    ).toBeUndefined();
    // Tie between open (y=200) and close (y=180) at y=190 -> picks open first.
    expect(snapToBar({ x: 50, y: 190 }, BAR, { barX: 50, priceToY, mode: 'strong' })).toEqual({
      time: BAR.openTime,
      price: 100,
    });
  });

  it('nearestBarIndex rounds half away from zero and rejects blank space outside the bars', () => {
    expect(nearestBarIndex(0, 10)).toBe(0);
    expect(nearestBarIndex(2.4, 10)).toBe(2);
    expect(nearestBarIndex(2.5, 10)).toBe(3);
    expect(nearestBarIndex(9.49, 10)).toBe(9);
    expect(nearestBarIndex(9.5, 10)).toBeUndefined();
    expect(nearestBarIndex(-0.49, 10)).toBe(0);
    expect(nearestBarIndex(-0.5, 10)).toBeUndefined();
    expect(nearestBarIndex(0, 0)).toBeUndefined();
    expect(nearestBarIndex(Number.NaN, 10)).toBeUndefined();
  });
});
