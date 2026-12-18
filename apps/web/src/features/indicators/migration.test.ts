// The chart's scripts as this device kept them before PineTS: read with PineTS's style ids.
import { BUNDLED_SOURCES } from '@md/indicators/bundled';
import { PINE_ENGINE } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { newInstance } from './picker.ts';
import { readInstances } from './store.ts';

const MINE = '//@version=6\nindicator("Mine")\nplot(ta.rsi(close, 14), "RSI")\nhline(70)\n';

function saved(id: string, source: string, styleOverrides: Record<string, string>) {
  return {
    id,
    script: { kind: 'library', id: 'sc_mine' },
    name: 'Mine',
    source,
    inputs: {},
    visible: true,
    styleOverrides,
    visualOrder: 'script',
    paneCollapsed: false,
  };
}

describe('the scripts kept on this device', () => {
  it("move a script saved for DegenView's engine to PineTS's style ids, once", () => {
    // DegenView numbered indicator 1, ta.rsi 2, plot 3, hline 4; PineTS's ids are plot 0, hline 1.
    const [read] = readInstances([
      saved('a', MINE, { 'plot.3.color': '00ff00ff', 'hline.4.width': '2' }),
    ]);
    expect(read).toEqual({
      ...saved('a', MINE, { 'plot.0.color': '00ff00ff', 'hline.1.width': '2' }),
      engine: PINE_ENGINE,
    });
    expect(readInstances([read])).toEqual([read]);
  });

  it('keep an instance added since as it is', () => {
    const added = {
      ...newInstance('EMA', BUNDLED_SOURCES.ema, { kind: 'bundled', id: 'ema' }),
      styleOverrides: { 'plot.0.color': 'ff0000ff' },
    };
    expect(added.engine).toBe(PINE_ENGINE);
    expect(readInstances([added])).toEqual([added]);
  });
});
