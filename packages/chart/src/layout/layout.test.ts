// Ported from the layout's tests in DegenView src/ui/chart/card/canvas_tests.rs and
// src/model/chart/canvas/tests.rs (the split as the card lays it out) (GPL-3.0-only).
import { COLLAPSED_PANE_HEIGHT } from '@md/core/chart/canvas';
import { describe, expect, it } from 'vitest';
import { scaleMetrics } from '../theme/index.ts';
import {
  MIN_PLOT_HEIGHT,
  PANE_SCALE_INSET,
  type PaneEntry,
  placeAxis,
  priceAxisWidth,
  splitChart,
  truncated,
} from './index.ts';

const SIZE = { cssWidth: 760, cssHeight: 520, dpr: 1 };
const pane = (instanceId: string, collapsed = false): PaneEntry => ({
  instanceId,
  name: instanceId.toUpperCase(),
  collapsed,
});

describe('the split by height', () => {
  it('without panes the price chart and its time axis take the whole height', () => {
    const split = splitChart(SIZE, [], null, 24);
    expect(split.main).toEqual({ x: 0, y: 0, width: 760, height: 520 });
    expect(split.plotBottom).toBe(496);
    const layout = placeAxis(split, 60);
    expect(layout.plot).toEqual({ x: 0, y: 0, width: 700, height: 496 });
    expect(layout.priceAxis).toEqual({ x: 700, y: 0, width: 60, height: 496 });
    expect(layout.timeAxis).toEqual({ x: 0, y: 496, width: 700, height: 24 });
    expect(layout.mainVisible).toBe(true);
  });

  it('expanded panes share 30 % under the time axis and a collapsed one is its strip', () => {
    const split = splitChart(SIZE, [pane('rsi'), pane('macd'), pane('vol', true)], null, 24);
    const [rsi, macd, volume] = split.panes;
    expect(rsi?.height).toBe(78);
    expect(macd?.height).toBe(78);
    expect(volume?.height).toBe(COLLAPSED_PANE_HEIGHT);
    expect(split.main.height).toBe(520 - 78 - 78 - 24);
    expect(rsi?.top).toBe(split.main.height);
    expect(macd?.top).toBe(split.main.height + 78);
    expect((volume?.top ?? 0) + (volume?.height ?? 0)).toBe(520);
    const layout = placeAxis(split, 60);
    const placed = layout.panes[0];
    expect(placed?.rect).toEqual({ x: 0, y: split.main.height, width: 700, height: 78 });
    expect(placed?.axis).toEqual({ x: 700, y: split.main.height, width: 60, height: 78 });
    expect(placed?.scaleTop).toBe(split.main.height + PANE_SCALE_INSET);
    expect(placed?.scaleHeight).toBe(78 - 2 * PANE_SCALE_INSET);
    expect(layout.panes.every((each) => each.separated)).toBe(true);
  });

  it('a maximized pane leaves the price chart its time axis, and no separator under it', () => {
    const split = splitChart(SIZE, [pane('rsi'), pane('macd')], 'rsi', 24);
    expect(split.heights.mainCollapsed).toBe(true);
    expect(split.main.height).toBe(24);
    expect(split.maximized).toBe('rsi');
    const layout = placeAxis(split, 60);
    expect(layout.mainVisible).toBe(false);
    expect(layout.plot.height).toBe(0);
    expect(layout.panes.map((each) => each.separated)).toEqual([false, true]);
  });

  it('a maximized pane that is not on the chart changes nothing', () => {
    const split = splitChart(SIZE, [pane('rsi')], 'gone', 24);
    expect(split.maximized).toBeNull();
    expect(split.heights.mainCollapsed).toBe(false);
  });

  it('a chart too short to plot in keeps only its time axis', () => {
    const layout = placeAxis(splitChart({ ...SIZE, cssHeight: 30 }, [], null, 24), 44);
    expect(layout.plot.height).toBeLessThan(MIN_PLOT_HEIGHT);
    expect(layout.mainVisible).toBe(false);
  });

  it('a size that is not a number lays out an empty chart', () => {
    const layout = placeAxis(
      splitChart({ cssWidth: Number.NaN, cssHeight: -5, dpr: 1 }, [], null, 24),
      44,
    );
    expect(layout.plot).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(layout.axisWidth).toBe(0);
  });
});

describe('the price axis width', () => {
  it('the axis is as wide as its widest label, in steps of four, within what the text allows', () => {
    const metrics = scaleMetrics(10);
    expect(priceAxisWidth(0, metrics)).toBe(44);
    expect(priceAxisWidth(40, metrics)).toBe(60);
    expect(priceAxisWidth(41, metrics)).toBe(60);
    expect(priceAxisWidth(44, metrics)).toBe(64);
    expect(priceAxisWidth(10_000, metrics)).toBe(148);
    expect(priceAxisWidth(0, scaleMetrics(16))).toBeCloseTo(44 * 1.6);
  });
});

describe('pane titles', () => {
  it('a title longer than its room is cut and ends in an ellipsis', () => {
    expect(truncated('RSI', 36)).toBe('RSI');
    expect(truncated('a'.repeat(40), 36)).toBe(`${'a'.repeat(35)}…`);
    expect([...truncated('🙂'.repeat(40), 36)].length).toBe(36);
  });
});
