// An app's layout limits (`Services.limits`): the session refuses an edit past them and says which
// limit in the catalog's words; the personal app's (none beyond the protocol's) refuses nothing.
import type { Layout, PineInstanceConfig } from '@md/protocol/layout';
import { MAX_CHARTS_PER_LAYOUT } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import {
  indicatorCount,
  type LayoutLimits,
  limitCrossed,
  limitMessage,
  NO_EXTRA_LIMITS,
} from '../../app/limits.ts';
import { FakeTimers } from '../../app/testing.tsx';
import { es } from '../../i18n/es.ts';
import { en } from '../../i18n/index.ts';
import { createDefaultLayoutContent, GRID_PRESETS } from './grid.ts';
import { activeChartOf, type LayoutApi, LayoutSession } from './session.ts';

const BTC = { source: 'binance', symbol: 'BTCUSDT' } as const;
const ONLINE: LayoutLimits = { maxCharts: 8, maxIndicators: 5 };

function script(id: string): PineInstanceConfig {
  return {
    id,
    name: `Script ${id}`,
    source: '//@version=6\nindicator("S", overlay = true)\nplot(close)\n',
    inputs: {},
    styleOverrides: {},
    visible: true,
    visualOrder: 'script',
    paneCollapsed: false,
  };
}

function charts(count: number, indicators = 0) {
  const content = createDefaultLayoutContent('c0', {
    market: BTC,
    timeframe: '1h',
    chartType: 'candles',
  });
  const first = content.charts[0];
  if (first === undefined) throw new Error('No chart.');
  return Array.from({ length: count }, (_, index) => ({
    ...first,
    id: `c${index}`,
    pineInstances: index === 0 ? Array.from({ length: indicators }, (_, k) => script(`p${k}`)) : [],
  }));
}

/** A layout API over one stored layout, answering writes with the next revision. */
function storeOf(layout: Layout): LayoutApi {
  let held = layout;
  const summary = () => ({
    id: held.id,
    name: held.name,
    revision: held.revision,
    createdAt: held.createdAt,
    updatedAt: held.updatedAt,
    chartCount: held.charts.length,
  });
  return {
    listLayouts: async () => [summary()],
    getLayout: async () => held,
    createLayout: async () => held,
    updateLayout: async (_id, body) => {
      held = { ...held, ...body, revision: held.revision + 1 } as Layout;
      return held;
    },
    renameLayout: async () => summary(),
    duplicateLayout: async () => held,
    deleteLayout: async () => undefined,
  };
}

async function sessionWith(limits: LayoutLimits | undefined, layout: Layout) {
  let next = 100;
  const session = new LayoutSession({
    api: storeOf(layout),
    timer: new FakeTimers().timer,
    initialSeed: { market: BTC, timeframe: '1h', chartType: 'candles' },
    readLegacyPineInstances: () => [],
    newChartId: () => {
      next += 1;
      return `c${next}`;
    },
    ...(limits === undefined ? {} : { limits }),
  });
  await session.start();
  return session;
}

function layoutOf(chartCount: number, indicators: number): Layout {
  const list = charts(chartCount, indicators);
  return {
    id: 'l1',
    name: 'Main',
    revision: 0,
    createdAt: 1,
    updatedAt: 1,
    ...createDefaultLayoutContent('c0', { market: BTC, timeframe: '1h', chartType: 'candles' }),
    grid: { columns: list.map((chart) => [chart.id]) },
    charts: list,
  };
}

describe('layout limits', () => {
  it('cross a limit only when an edit grows past it', () => {
    expect(limitCrossed(ONLINE, { charts: charts(8) }, { charts: charts(9) })).toBe('charts');
    expect(limitCrossed(ONLINE, { charts: charts(7) }, { charts: charts(8) })).toBeNull();
    expect(limitCrossed(ONLINE, { charts: charts(1, 5) }, { charts: charts(1, 6) })).toBe(
      'indicators',
    );
    expect(limitCrossed(ONLINE, { charts: charts(1, 4) }, { charts: charts(1, 5) })).toBeNull();
    // A layout already over a limit may still be edited elsewhere, and trimmed.
    expect(limitCrossed(ONLINE, { charts: charts(10) }, { charts: charts(10) })).toBeNull();
    expect(limitCrossed(ONLINE, { charts: charts(1, 7) }, { charts: charts(1, 6) })).toBeNull();
    expect(
      limitCrossed(NO_EXTRA_LIMITS, { charts: charts(1, 40) }, { charts: charts(1, 41) }),
    ).toBeNull();
    expect(NO_EXTRA_LIMITS.maxCharts).toBe(MAX_CHARTS_PER_LAYOUT);
    expect(indicatorCount({ charts: [...charts(1, 3), ...charts(1, 2)] })).toBe(5);
  });

  it('are said in the catalog’s words', () => {
    expect(limitMessage('charts', ONLINE, en)).toBe('A layout holds at most 8 charts.');
    expect(limitMessage('indicators', ONLINE, en)).toBe('A layout holds at most 5 indicators.');
    expect(limitMessage('indicators', ONLINE, es)).toBe(
      'Un diseño admite como máximo 5 indicadores.',
    );
  });

  it('refuse a sixth indicator and a ninth chart, and say so', async () => {
    const full = await sessionWith(ONLINE, layoutOf(8, 5));
    const chart = activeChartOf(full.getState());
    if (chart === null) throw new Error('No chart.');
    expect(full.setPineInstances(chart.id, [...chart.pineInstances, script('p9')])).toBe(false);
    expect(full.getState().actionError).toBe('A layout holds at most 5 indicators.');
    expect(full.addChart()).toBeNull();
    expect(full.getState().actionError).toBe('A layout holds at most 8 charts.');
    const nine = GRID_PRESETS.find((preset) => preset.chartCount === 9);
    if (nine === undefined) throw new Error('No 9-chart preset.');
    expect(full.setGridPreset(nine)).toBe(false);
    expect(full.getState().active?.charts).toHaveLength(8);
    expect(indicatorCount(full.getState().active ?? { charts: [] })).toBe(5);
    // Below the limit an edit goes through.
    expect(full.setPineInstances(chart.id, chart.pineInstances.slice(1))).toBe(true);
    expect(full.getState().actionError).toBeNull();
  });

  it('refuse nothing more in the personal app', async () => {
    const personal = await sessionWith(undefined, layoutOf(8, 5));
    const chart = activeChartOf(personal.getState());
    if (chart === null) throw new Error('No chart.');
    expect(personal.setPineInstances(chart.id, [...chart.pineInstances, script('p9')])).toBe(true);
    expect(personal.addChart()).not.toBeNull();
    expect(personal.getState().actionError).toBeNull();
  });
});
