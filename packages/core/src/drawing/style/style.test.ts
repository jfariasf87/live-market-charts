// Ported from DegenView src/model/drawings/style.rs (style tests, GPL-3.0-only).
import {
  type Drawing,
  type DrawingStyle,
  STROKE_WIDTH_LIMITS,
  TEXT_SIZE_LIMITS,
} from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import {
  baseStyleDefaults,
  coloredStyle,
  compactStyle,
  defaultStyle,
  packRgba,
  resolveDrawingStyle,
  resolveStyle,
  STYLE_BLUE,
  sanitizeStyle,
} from './index.ts';

describe('drawing/style (DegenView model/drawings/style.rs)', () => {
  it('a_style_decodes_from_a_partial_row', () => {
    const partial = JSON.parse('{"stroke":{"width":5.0},"extendRight":true}') as DrawingStyle;
    const style = resolveDrawingStyle(partial);
    expect(style.stroke.width).toBe(5);
    expect(style.stroke.color).toBe(STYLE_BLUE);
    expect(style.extendRight).toBe(true);
    expect(style.extendLeft).toBe(false);
    expect(resolveDrawingStyle(JSON.parse('{}') as DrawingStyle)).toEqual(baseStyleDefaults());
  });

  it('sanitizing_repairs_a_damaged_style', () => {
    const damaged = baseStyleDefaults();
    damaged.stroke.width = Number.NaN;
    damaged.middleLine.width = -3;
    damaged.text.size = Number.POSITIVE_INFINITY;
    const fixed = sanitizeStyle(damaged);
    expect(fixed.stroke.width).toBe(2);
    expect(fixed.middleLine.width).toBe(0.5);
    expect(fixed.text.size).toBe(14);

    const huge = baseStyleDefaults();
    huge.stroke.width = 1e9;
    huge.text.size = 1;
    const clamped = sanitizeStyle(huge);
    expect(clamped.stroke.width).toBe(STROKE_WIDTH_LIMITS.max);
    expect(clamped.text.size).toBe(TEXT_SIZE_LIMITS.min);
  });

  it('colored_tints_stroke_text_and_fill_together', () => {
    const style = coloredStyle(packRgba(10, 20, 30, 255), 40, true);
    expect(style.stroke.color).toBe(packRgba(10, 20, 30, 255));
    expect(style.text.color).toBe(packRgba(10, 20, 30, 255));
    expect(style.fill.color).toBe(packRgba(10, 20, 30, 40));
    expect(style.fill.enabled).toBe(true);
  });

  it('resolveStyle resolves sparse drawing styles over defaults and compactStyle round-trips', () => {
    const sparse = compactStyle(defaultStyle('trend_line'));
    expect(sparse).toEqual({
      stroke: { color: 0x0a84ffff, width: 1.5 },
      text: { color: 0x0a84ffff, valign: 'bottom' },
    });
    const drawing: Drawing = {
      id: 'tl-1',
      tool: 'trend_line',
      anchors: [
        { time: 1_000, price: 10 },
        { time: 2_000, price: 20 },
      ],
      style: sparse,
    };
    expect(resolveStyle(drawing)).toEqual(defaultStyle('trend_line'));
    expect(resolveStyle({ style: undefined })).toEqual(baseStyleDefaults());
  });

  it('fields a newer version wrote survive resolving, sanitizing and compacting', () => {
    const pitchforkLevels = baseStyleDefaults().pitchforkLevels.map((level) => ({
      ...level,
      label: 'kept',
    }));
    const stored = {
      stroke: { width: 3, glow: 2 },
      regression: { upperDev: 1.5, source: 'hl2' },
      fib: { reverse: true, second: [0.5] },
      pitchforkLevels,
    } as DrawingStyle;
    expect(compactStyle(sanitizeStyle(stored))).toEqual(stored);
    expect(compactStyle(resolveDrawingStyle(stored))).toEqual(stored);
  });

  it('sanitizing keeps two Fibonacci levels of one ratio when their alt differs', () => {
    const level = { ratio: 1, enabled: true, color: STYLE_BLUE, width: 2, dash: 'solid' } as const;
    const levels = [level, { ...level, alt: true }, { ...level, alt: false }];
    const clean = sanitizeStyle({ fib: { levels } }).fib.levels;
    expect(clean).toEqual([level, { ...level, alt: true }]);
  });
});
