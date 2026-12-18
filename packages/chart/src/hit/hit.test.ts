// Ported from DegenView src/ui/chart/card/navigation_tests.rs (where a press lands) (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import type { PineOutputView } from '../api/index.ts';
import { series, testEngine } from '../engine/testing.ts';
import { contains, HitRegistry, regionAt } from './index.ts';

const output = { overlay: false, revision: 1 } as unknown as PineOutputView;

function chartWithPane() {
  const engine = testEngine();
  engine.setBars(series(300));
  engine.setPine('rsi', output, {
    name: 'RSI',
    visible: true,
    visualOrder: 'script',
    paneCollapsed: false,
    order: 0,
  });
  return engine.frame();
}

describe('where a point of the chart lies', () => {
  it('the plot, the price axis right of it, the time axis under it, then the panes', () => {
    const frame = chartWithPane();
    const { plot, timeAxis, panes } = frame;
    const pane = panes[0];
    if (pane === undefined) throw new Error('a pane');
    const right = plot.x + plot.width;
    const bottom = plot.y + plot.height;
    expect(regionAt(frame, 10, 10)).toEqual({ region: 'plot' });
    expect(regionAt(frame, right, bottom), 'the plot holds its edges').toEqual({ region: 'plot' });
    expect(regionAt(frame, right + 5, 10)).toEqual({ region: 'price_axis' });
    expect(regionAt(frame, 10, bottom + 5)).toEqual({ region: 'time_axis' });
    expect(regionAt(frame, right + 5, bottom + 5), 'the corner is neither axis').toEqual({
      region: 'elsewhere',
    });
    expect(regionAt(frame, 10, timeAxis.y + timeAxis.height + 5)).toEqual({
      region: 'pane',
      pane: 'rsi',
    });
    expect(regionAt(frame, right + 5, pane.rect.y + 5), 'a pane takes its axis too').toEqual({
      region: 'pane',
      pane: 'rsi',
    });
    expect(regionAt(frame, -1, 10)).toEqual({ region: 'elsewhere' });
    expect(regionAt(frame, 10, frame.size.cssHeight + 1)).toEqual({ region: 'elsewhere' });
  });

  it('a chart with no bars has no plot to land on', () => {
    const frame = testEngine().frame();
    expect(frame.scale).toBeNull();
    expect(regionAt(frame, 10, 10)).toEqual({ region: 'elsewhere' });
  });

  it('a rectangle holds its edges', () => {
    const rect = { x: 0, y: 0, width: 10, height: 5 };
    expect([contains(rect, 0, 0), contains(rect, 10, 5), contains(rect, 10.01, 5)]).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe('the hit registry', () => {
  it('the topmost target wins: the higher layer, then the target added last', () => {
    const hits = new HitRegistry();
    const rect = { x: 0, y: 0, width: 20, height: 20 };
    hits.set('panes', 1300, [
      { id: 'collapse', rect, value: 'collapse' },
      { id: 'remove', rect, value: 'remove' },
    ]);
    expect(hits.at(5, 5)?.target.id).toBe('remove');
    hits.set('navigation', 1600, [{ id: 'reset', rect, value: 'reset' }]);
    expect(hits.at(5, 5)).toEqual({
      owner: 'navigation',
      target: { id: 'reset', rect, value: 'reset' },
    });
    expect(hits.at(30, 30)).toBeNull();
  });

  it("a layer's paint replaces its own targets, and clearing forgets them", () => {
    const hits = new HitRegistry();
    hits.set('panes', 1300, [{ id: 'a', rect: { x: 0, y: 0, width: 10, height: 10 }, value: 1 }]);
    hits.set('panes', 1300, [{ id: 'b', rect: { x: 50, y: 0, width: 10, height: 10 }, value: 2 }]);
    expect(hits.at(5, 5)).toBeNull();
    expect(hits.at(55, 5)?.target.id).toBe('b');
    hits.clear('panes');
    expect(hits.at(55, 5)).toBeNull();
    hits.set('panes', 1300, []);
    expect(hits.at(55, 5)).toBeNull();
  });
});
