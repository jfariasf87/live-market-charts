// Ported from DegenView src/ui/chart/canvas.rs's tests and the theme's in
// src/ui/chart/card/canvas_tests.rs (GPL-3.0-only).
import { resolveCanvas } from '@md/core/chart/canvas';
import { CHART_STYLE_DEFAULTS, SCALE_TEXT_SIZES } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { PALETTE } from '../engine/testing.ts';
import {
  crisp,
  dashPattern,
  fontPixels,
  isTransparent,
  packedCss,
  readableOn,
  resolveFrameTheme,
  scaleMetrics,
  TEXT_CONTRAST,
  tagInk,
  themeMetrics,
  withOpacity,
} from './index.ts';

const resolve = (canvas: Parameters<typeof resolveCanvas>[0]) =>
  resolveFrameTheme({
    palette: PALETTE,
    canvas: resolveCanvas(canvas),
    up: CHART_STYLE_DEFAULTS.bullish,
    down: CHART_STYLE_DEFAULTS.bearish,
  });

describe('colours', () => {
  it('a packed colour is CSS hex, with its alpha only when it is not opaque', () => {
    expect(packedCss(0x0a141eff)).toBe('#0a141e');
    expect(packedCss(0xff000064)).toBe('#ff000064');
    expect(packedCss(0)).toBe('#00000000');
  });

  it("a colour drawn fainter keeps its channels and scales its own alpha (egui's gamma_multiply)", () => {
    expect(withOpacity('#2b2f36', 0.65)).toBe('rgba(43, 47, 54, 0.65)');
    expect(withOpacity('#fff8', 0.5)).toBe('rgba(255, 255, 255, 0.267)');
    expect(withOpacity('rgba(10, 20, 30, 0.5)', 0.5)).toBe('rgba(10, 20, 30, 0.25)');
    expect(withOpacity('rgb(10 20 30 / 40%)', 0.5)).toBe('rgba(10, 20, 30, 0.2)');
    // A form it does not read is mixed by the browser.
    expect(withOpacity('oklch(70% 0.1 200)', 0.65)).toBe(
      'color-mix(in srgb, oklch(70% 0.1 200) 65%, transparent)',
    );
  });

  it('only a colour with no alpha at all paints nothing', () => {
    expect(isTransparent('#ffffff00')).toBe(true);
    expect(isTransparent('rgba(1, 2, 3, 0)')).toBe(true);
    expect(isTransparent('#ffffff01')).toBe(false);
    expect(isTransparent('red')).toBe(false);
  });
});

describe('the print of a tag filled with a series colour', () => {
  it('is white on every fill while the palette has no ink of its own, as DegenView prints it', () => {
    expect(tagInk(PALETTE, '#30d158')).toBe('#ffffff');
    expect(tagInk(PALETTE, '#f2c94c')).toBe('#ffffff');
  });

  it('is the palette’s ink where that reads better than white, and white where it does not', () => {
    const inked = { ...PALETTE, tagInk: '#16130b' };
    // A light gold and a bright red read better in dark print; a dark brown in white.
    expect(tagInk(inked, '#f2c94c')).toBe('#16130b');
    expect(tagInk(inked, 'rgb(236, 72, 52)')).toBe('#16130b');
    expect(tagInk(inked, '#3a1e08')).toBe('#ffffff');
    // Lightness as the eye weighs it: a bright green is light, a strong blue is dark.
    expect(tagInk(inked, '#30d158')).toBe('#16130b');
    expect(tagInk(inked, '#2962ff')).toBe('#ffffff');
    // What it cannot read, the fill or the ink, is printed white.
    expect(tagInk(inked, 'oklch(80% 0.1 90)')).toBe('#ffffff');
    expect(tagInk({ ...PALETTE, tagInk: 'oklch(20% 0 0)' }, '#f2c94c')).toBe('#ffffff');
  });
});

describe('a series colour as text on the chart’s background', () => {
  const channelsOf = (color: string): number[] =>
    /^#[0-9a-f]{6}$/i.test(color)
      ? [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16))
      : (color.match(/\d+/g) ?? []).slice(0, 3).map(Number);
  const luminance = (color: string): number => {
    const [r = 0, g = 0, b = 0] = channelsOf(color).map((value) => {
      const share = value / 255;
      return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string): number =>
    (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
  /** `color` taken `step` twentieths of the way to black or white. */
  const stepped = (color: string, pole: 0 | 255, step: number): string =>
    `rgb(${channelsOf(color)
      .map((channel) => Math.round(channel + ((pole - channel) * step) / 20))
      .join(', ')})`;

  it('is the colour itself where it already reads at 4.5:1', () => {
    expect(TEXT_CONTRAST).toBe(4.5);
    expect(contrast('#30d158', PALETTE.surface)).toBeGreaterThan(4.5);
    expect(readableOn('#30d158', PALETTE.surface)).toBe('#30d158');
    expect(readableOn('#f5484c', PALETTE.surface)).toBe('#f5484c');
  });

  it('is the nearest darker shade that reads on a light background', () => {
    for (const color of ['#30d158', '#f5484c', '#f2c94c']) {
      expect(contrast(color, '#ffffff'), color).toBeLessThan(4.5);
      const shade = readableOn(color, '#ffffff');
      expect(contrast(shade, '#ffffff'), shade).toBeGreaterThanOrEqual(4.5);
      const step = Array.from({ length: 20 }, (_, at) => at + 1).find(
        (at) => stepped(color, 0, at) === shade,
      );
      expect(step, `${shade} is a step from ${color} towards black`).toBeDefined();
      // One step nearer the colour would not read.
      expect(contrast(stepped(color, 0, (step ?? 1) - 1), '#ffffff')).toBeLessThan(4.5);
    }
  });

  it('is the nearest lighter shade that reads on a dark background', () => {
    const shade = readableOn('#7a1010', '#16181c');
    expect(contrast('#7a1010', '#16181c')).toBeLessThan(4.5);
    expect(contrast(shade, '#16181c')).toBeGreaterThanOrEqual(4.5);
    const step = Array.from({ length: 20 }, (_, at) => at + 1).find(
      (at) => stepped('#7a1010', 255, at) === shade,
    );
    expect(step).toBeDefined();
    expect(contrast(stepped('#7a1010', 255, (step ?? 1) - 1), '#16181c')).toBeLessThan(4.5);
  });

  it('reads on both ends of a gradient', () => {
    const shade = readableOn('#30d158', '#ffffff', '#c8ccd4');
    expect(contrast(shade, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(shade, '#c8ccd4')).toBeGreaterThanOrEqual(4.5);
    // The darker end asks for a darker shade than white alone.
    expect(luminance(shade)).toBeLessThan(luminance(readableOn('#30d158', '#ffffff')));
  });

  it('ends at black or white where no shade of the colour reads on every surface', () => {
    // On a mid grey only black itself reads; across white and black nothing does.
    expect(readableOn('#30d158', '#ffffff', '#777777')).toBe('#000000');
    expect(readableOn('#30d158', '#000000', '#ffffff')).toBe('#ffffff');
  });

  it('leaves the colour as it is with no surface, or with a colour or a surface it cannot read', () => {
    expect(readableOn('#30d158')).toBe('#30d158');
    expect(readableOn('oklch(80% 0.2 140)', '#ffffff')).toBe('oklch(80% 0.2 140)');
    expect(readableOn('#30d158', 'oklch(100% 0 0)')).toBe('#30d158');
    expect(readableOn('#30d158', '#16181c', 'oklch(100% 0 0)')).toBe('#30d158');
    // One surface it cannot read is enough: it cannot say the shade would read there.
    expect(readableOn('#30d158', '#ffffff', 'oklch(100% 0 0)')).toBe('#30d158');
  });
});

describe('the frame theme', () => {
  it('a_solid_background_fills_the_chart_with_the_chosen_colour', () => {
    const theme = resolve({ background: { solid: 0x0a141eff } });
    expect(theme.background).toEqual({ top: '#0a141e', bottom: '#0a141e' });
    expect(resolve(undefined).background).toEqual({
      top: PALETTE.surface,
      bottom: PALETTE.surface,
    });
  });

  it('a gradient runs from its own colours, the theme filling the ones it leaves unset', () => {
    const theme = resolve({
      background: { mode: 'gradient', top: 0x010203ff, bottom: 0xc86432ff },
    });
    expect(theme.background).toEqual({ top: '#010203', bottom: '#c86432' });
    expect(resolve({ background: { mode: 'gradient' } }).background).toEqual({
      top: PALETTE.surface,
      bottom: PALETTE.gradientBottom,
    });
  });

  it('the vertical grid takes the theme grid at 65 %, the horizontal grid and separators in full', () => {
    const theme = resolve(undefined);
    expect(theme.verticalGrid?.color).toBe(withOpacity(PALETTE.grid, 0.65));
    expect(theme.horizontalGrid?.color).toBe(PALETTE.grid);
    expect(theme.paneSeparator?.color).toBe(PALETTE.grid);
  });

  it('a_custom_grid_colour_is_used_as_picked_including_its_opacity', () => {
    const theme = resolve({ horizontalGrid: { color: 0xff000064 } });
    expect(theme.horizontalGrid?.color).toBe('#ff000064');
  });

  it('switched-off lines are null, and the crosshair is drawn whatever its switch says', () => {
    const theme = resolve({
      verticalGrid: { visible: false },
      horizontalGrid: { visible: false },
      paneSeparator: { visible: false },
      crosshair: { visible: false },
    });
    expect([theme.verticalGrid, theme.horizontalGrid, theme.paneSeparator]).toEqual([
      null,
      null,
      null,
    ]);
    expect(theme.crosshair.color).toBe(PALETTE.crosshair);
  });

  it('scale_lines_use_their_own_colour', () => {
    const theme = resolve({ scales: { lineColor: 0x01c803ff, textColor: 0x090807ff } });
    expect(theme.scaleLine).toBe('#01c803');
    expect(theme.scaleText).toBe('#090807');
    expect(resolve(undefined).scaleLine).toBe(PALETTE.border);
    expect(resolve(undefined).scaleText).toBe(PALETTE.textSecondary);
  });

  it('the_scale_text_size_reaches_both_axes_and_widens_the_axis', () => {
    const small = resolve(undefined);
    const large = resolve({ scales: { textSize: 16 } });
    expect([fontPixels(small.priceFont), fontPixels(small.timeFont)]).toEqual([10, 9]);
    expect([fontPixels(large.priceFont), fontPixels(large.timeFont)]).toEqual([16, 15]);
    expect(themeMetrics(large).minAxisWidth).toBeGreaterThan(themeMetrics(small).minAxisWidth);
  });

  it('the up and down colours are the chart style’s', () => {
    const theme = resolve(undefined);
    expect([theme.up, theme.down]).toEqual(['#30d158', '#ff453a']);
  });
});

describe('sizes from the scale text', () => {
  it('a_larger_scale_text_makes_the_time_axis_taller_and_the_plot_shorter', () => {
    const heights = SCALE_TEXT_SIZES.map((size) => scaleMetrics(size).timeAxisHeight);
    expect(heights[0]).toBe(24);
    expect(scaleMetrics(18).timeAxisHeight).toBeGreaterThan(scaleMetrics(10).timeAxisHeight);
    expect([...heights].sort((a, b) => a - b)).toEqual(heights);
  });

  it('the default size gives a 44 px axis, 52 px label spacing and a 9 px tag half', () => {
    expect(scaleMetrics(10)).toEqual({
      priceSize: 10,
      timeSize: 9,
      timeAxisHeight: 24,
      tagHalfHeight: 9,
      minAxisWidth: 44,
      maxAxisWidth: 148,
      priceTickSpacing: 56,
      paneTickSpacing: 28,
    });
  });
});

describe('lines', () => {
  it('a dash is six plus the width with a gap of four; a dot as long as the width', () => {
    expect(dashPattern('solid', 1)).toBeNull();
    expect(dashPattern('dashed', 2)).toEqual([8, 4]);
    expect(dashPattern('dotted', 0.5)).toEqual([1, 2.5]);
  });

  it('a hairline sits on a pixel centre, an even width on a pixel edge (crisp)', () => {
    expect(crisp(10.2, 1, 1)).toBe(10.5);
    expect(crisp(10.7, 2, 1)).toBe(11);
    // At twice the pixels a one-pixel line is two device pixels thick: it sits on an edge.
    expect(crisp(10.2, 1, 2)).toBe(10);
    expect(crisp(10.3, 1.5, 2)).toBe(10.25);
    // A ratio under a half counts as a half.
    expect(crisp(10.2, 1, 0)).toBe(11);
  });
});
