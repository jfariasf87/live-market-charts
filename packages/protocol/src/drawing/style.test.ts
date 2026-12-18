import { describe, expect, it } from 'vitest';
import {
  CHANNEL_DEFAULT_LEVELS,
  DRAWING_STYLE_DEFAULTS,
  DrawingStyle,
  FIB_RETRACEMENT_LEVELS,
  PITCHFORK_DEFAULT_LEVELS,
} from './style.ts';

describe('drawing style', () => {
  it('accepts its own defaults and an empty style', () => {
    expect(DrawingStyle.parse(DRAWING_STYLE_DEFAULTS)).toEqual(DRAWING_STYLE_DEFAULTS);
    expect(DrawingStyle.parse({})).toEqual({});
  });

  it('starts in the Charting Library’s blue, two pixels wide, nothing extended', () => {
    expect(DRAWING_STYLE_DEFAULTS.stroke).toEqual({ color: 0x2962ffff, width: 2, dash: 'solid' });
    expect(DRAWING_STYLE_DEFAULTS.fill).toEqual({ enabled: false, color: 0x2962ff33 });
    expect([DRAWING_STYLE_DEFAULTS.extendLeft, DRAWING_STYLE_DEFAULTS.extendRight]).toEqual([
      false,
      false,
    ]);
  });

  it('turns on the pitchfork’s 0.5 and 1 levels and none of the channel’s', () => {
    const on = PITCHFORK_DEFAULT_LEVELS.filter((level) => level.line.enabled).map((l) => l.ratio);
    expect(on).toEqual([0.5, 1]);
    expect(PITCHFORK_DEFAULT_LEVELS).toHaveLength(9);
    expect(CHANNEL_DEFAULT_LEVELS.map((level) => level.ratio)).toEqual([0.25, 0.75, -0.25, 1.25]);
    expect(CHANNEL_DEFAULT_LEVELS.every((level) => !level.line.enabled)).toBe(true);
  });

  it('lists the retracement’s 24 slots, the first eleven on', () => {
    expect(FIB_RETRACEMENT_LEVELS).toHaveLength(24);
    const on = FIB_RETRACEMENT_LEVELS.filter((level) => level.enabled).map((level) => level.ratio);
    expect(on).toEqual([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236]);
  });

  it('replaces a level list whole, so a list of the wrong length is no style', () => {
    expect(DrawingStyle.safeParse({ pitchforkLevels: [] }).success).toBe(false);
    expect(DrawingStyle.safeParse({ channelLevels: PITCHFORK_DEFAULT_LEVELS }).success).toBe(false);
    const [first] = FIB_RETRACEMENT_LEVELS;
    const twentyFive = [...FIB_RETRACEMENT_LEVELS, first];
    expect(DrawingStyle.safeParse({ fib: { levels: twentyFive } }).success).toBe(false);
    // A level is stored whole.
    expect(DrawingStyle.safeParse({ fib: { levels: [{ ratio: 0.5 }] } }).success).toBe(false);
  });

  it('refuses a risk over 100 percent, and allows any amount at risk', () => {
    expect(DrawingStyle.safeParse({ position: { risk: 101 } }).success).toBe(false);
    expect(DrawingStyle.safeParse({ position: { risk: 101, riskPercent: true } }).success).toBe(
      false,
    );
    expect(DrawingStyle.safeParse({ position: { risk: 5_000, riskPercent: false } }).success).toBe(
      true,
    );
  });

  it('refuses values the renderer cannot draw', () => {
    for (const style of [
      { stroke: { width: 0.4 } },
      { stroke: { width: 61 } },
      { text: { size: 7 } },
      { text: { size: 73 } },
      { text: { align: 'justify' } },
      { headEnd: 'circle' },
      { boxWidth: 2_001 },
      { middleLine: { dash: 'dash_dot' } },
      { fib: { levels: [{ ...FIB_RETRACEMENT_LEVELS[0], ratio: 101 }] } },
      { position: { qtyPrecision: 9 } },
      { position: { leverage: 0 } },
      { fill: { color: 0x1_0000_0000 } },
    ]) {
      expect(DrawingStyle.safeParse(style).success, JSON.stringify(style)).toBe(false);
    }
  });
});
