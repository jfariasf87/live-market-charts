import { describe, expect, it } from 'vitest';
import { CANVAS_DEFAULTS, CanvasSettings } from './canvas.ts';

describe('canvas', () => {
  it('accepts its own defaults, with the crosshair dashed and the readout on', () => {
    expect(CanvasSettings.parse(CANVAS_DEFAULTS)).toEqual(CANVAS_DEFAULTS);
    expect(CANVAS_DEFAULTS.crosshair.dash).toBe('dashed');
    expect(CANVAS_DEFAULTS.verticalGrid.dash).toBe('solid');
    expect(CANVAS_DEFAULTS.ohlcReadout).toBe(true);
  });

  it('round-trips a customised canvas and leaves theme colours out', () => {
    const canvas = {
      background: { mode: 'gradient', top: 0x131722ff, bottom: 0x1e222dff },
      horizontalGrid: { visible: false },
      crosshair: { color: 0x9598a180, width: 2, dash: 'dotted' },
      watermark: { mode: 'replay' },
      scales: { textSize: 13, textColor: 0xb2b5beff },
      buttons: { navigation: 'always', pane: 'never' },
      margins: { top: 45, bottom: 35, right: 0 },
      ohlcReadout: false,
    } satisfies CanvasSettings;
    expect(CanvasSettings.parse(JSON.parse(JSON.stringify(canvas)))).toEqual(canvas);
  });

  it('refuses margins that leave less than a fifth of the plot for the price', () => {
    expect(CanvasSettings.safeParse({ margins: { top: 45, bottom: 36 } }).success).toBe(false);
    // An absent margin counts at its default: 45 + 8 fits, 45 + 45 does not.
    expect(CanvasSettings.safeParse({ margins: { top: 45 } }).success).toBe(true);
    expect(CanvasSettings.safeParse({ margins: { bottom: 45, top: 40 } }).success).toBe(false);
    expect(CanvasSettings.safeParse({ margins: { top: 46 } }).success).toBe(false);
    expect(CanvasSettings.safeParse({ margins: { right: 201 } }).success).toBe(false);
  });

  it('refuses sizes and widths the settings do not offer', () => {
    for (const canvas of [
      { scales: { textSize: 15 } },
      { crosshair: { width: 5 } },
      { verticalGrid: { width: 0 } },
      { watermark: { mode: 'description' } },
      { buttons: { navigation: 'hover' } },
      { background: { mode: 'image' } },
    ]) {
      expect(CanvasSettings.safeParse(canvas).success, JSON.stringify(canvas)).toBe(false);
    }
  });
});
