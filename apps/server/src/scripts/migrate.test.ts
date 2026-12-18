// The start-up move of saved Pine data to PineTS: what is written back, at which revision, and
// what is left alone. The migration itself is `@md/pine-bridge/migrate`'s; here a stand-in swaps
// one known source and marks every instance, so the server's part is what is checked.
import type { Migration } from '@md/pine-bridge/migrate';
import type { PineAlert } from '@md/protocol/alert';
import {
  DEFAULT_LAYOUT_LINKING,
  DEFAULT_TIME_SYNC,
  type Layout,
  PINE_ENGINE,
  type PineInstanceConfig,
} from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import type { Draft } from '../contracts/store.ts';
import { MemoryAlertRepository, MemoryLayoutRepository } from '../contracts/testing/documents.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryScriptRepository } from '../contracts/testing/scripts.ts';
import { moveSavedPine, PINE_MIGRATION } from './migrate.ts';

const OLD = '//@version=6\nindicator("Old")\nplot(close)\n';
const NEW = '//@version=6\nindicator("New")\nplot(close)\n';
const MINE = '//@version=6\nindicator("Mine")\nplot(open)\n';

/** Swaps `OLD` for `NEW` and marks every unmarked instance, renaming its one style key. */
const STAND_IN: Migration = {
  migrateScriptSource: (source) => (source === OLD ? NEW : source),
  migratePineInstance: (instance) =>
    instance.engine === PINE_ENGINE
      ? instance
      : { ...instance, styleOverrides: { 'plot.0.color': 'ff0000ff' }, engine: PINE_ENGINE },
};

function instance(id: string, change: Partial<PineInstanceConfig> = {}): PineInstanceConfig {
  return {
    id,
    name: 'Script',
    source: MINE,
    inputs: {},
    visible: true,
    styleOverrides: { 'plot.2.color': 'ff0000ff' },
    visualOrder: 'script',
    paneCollapsed: false,
    ...change,
  };
}

function layout(name: string, instances: PineInstanceConfig[]): Draft<Layout> {
  return {
    name,
    createdAt: 1,
    updatedAt: 1,
    grid: { columns: [['chart-1']] },
    charts: [
      {
        id: 'chart-1',
        market: { source: 'binance', symbol: 'BTCUSDT' },
        timeframe: '1h',
        chartType: 'candles',
        scaleMode: 'regular',
        pineInstances: instances,
        overlays: [],
      },
    ],
    linking: { ...DEFAULT_LAYOUT_LINKING },
    timeSync: { ...DEFAULT_TIME_SYNC },
    autosave: true,
  } as Draft<Layout>;
}

function alert(source: string): Draft<PineAlert> {
  return {
    scriptName: 'Alert',
    source,
    inputs: {},
    market: { source: 'binance', symbol: 'BTCUSDT' },
    timeframe: '1h',
    delivery: { push: false, webhookIds: [] },
    state: 'active',
    createdAt: 1,
    updatedAt: 1,
  };
}

function stores() {
  const scripts = new MemoryScriptRepository();
  const alerts = new MemoryAlertRepository();
  const layouts = new MemoryLayoutRepository();
  return { scripts, alerts, layouts, saved: { scripts, pineAlerts: alerts.pine, layouts } };
}

function inserted<T>(result: { readonly ok: boolean; readonly value?: T }): T {
  if (!result.ok || result.value === undefined) throw new Error('the insert was refused');
  return result.value;
}

describe('moving saved Pine data to PineTS', () => {
  it('writes back each changed script, alert and layout once, at its next revision', () => {
    const { scripts, alerts, layouts, saved } = stores();
    const draft = { kind: 'indicator' as const, createdAt: 1, updatedAt: 1 };
    const old = inserted(scripts.insert({ ...draft, name: 'Old', source: OLD }));
    const mine = inserted(scripts.insert({ ...draft, name: 'Mine', source: MINE }));
    const oldAlert = inserted(alerts.pine.insert(alert(OLD)));
    const mineAlert = inserted(alerts.pine.insert(alert(MINE)));
    const unmarked = inserted(layouts.insert(layout('Unmarked', [instance('a'), instance('b')])));
    const marked = inserted(
      layouts.insert(layout('Marked', [instance('c', { engine: PINE_ENGINE })])),
    );
    const logger = new RecordingLogger();

    expect(moveSavedPine(saved, STAND_IN, logger)).toEqual({
      scripts: 1,
      pineAlerts: 1,
      layouts: 1,
    });
    expect(scripts.get(old.id)).toMatchObject({ source: NEW, revision: old.revision + 1 });
    expect(scripts.get(mine.id)).toEqual(mine);
    expect(alerts.pine.get(oldAlert.id)).toMatchObject({ source: NEW, revision: 1 });
    expect(alerts.pine.get(mineAlert.id)).toEqual(mineAlert);
    const moved = layouts.get(unmarked.id);
    expect(moved?.revision).toBe(unmarked.revision + 1);
    expect(moved?.charts[0]?.pineInstances).toEqual([
      { ...instance('a'), styleOverrides: { 'plot.0.color': 'ff0000ff' }, engine: PINE_ENGINE },
      { ...instance('b'), styleOverrides: { 'plot.0.color': 'ff0000ff' }, engine: PINE_ENGINE },
    ]);
    expect(layouts.get(marked.id)).toEqual(marked);
    expect(logger.entries).toEqual([
      expect.objectContaining({
        level: 'info',
        fields: { scripts: 1, pineAlerts: 1, layouts: 1 },
      }),
    ]);

    // A second start finds nothing to move and says nothing.
    expect(moveSavedPine(saved, STAND_IN, logger)).toEqual({
      scripts: 0,
      pineAlerts: 0,
      layouts: 0,
    });
    expect(logger.entries).toHaveLength(1);
  });

  it('logs a write the store refuses and goes on with the rest', () => {
    const { scripts, alerts, saved } = stores();
    const draft = { kind: 'indicator' as const, createdAt: 1, updatedAt: 1 };
    const old = inserted(scripts.insert({ ...draft, name: 'Old', source: OLD }));
    const oldAlert = inserted(alerts.pine.insert(alert(OLD)));
    scripts.fault = 'failed';
    const logger = new RecordingLogger();
    expect(moveSavedPine(saved, STAND_IN, logger)).toEqual({
      scripts: 0,
      pineAlerts: 1,
      layouts: 0,
    });
    expect(scripts.get(old.id)?.source).toBe(OLD);
    expect(alerts.pine.get(oldAlert.id)?.source).toBe(NEW);
    expect(logger.entries[0]).toMatchObject({
      level: 'warn',
      fields: { id: old.id, code: 'storage_unavailable' },
    });
  });

  it("moves a user's chart script to PineTS's style ids with the real migration", () => {
    const { layouts, saved } = stores();
    // DegenView numbered indicator 1, plot 2; PineTS's id for the plot is 0.
    const kept = inserted(layouts.insert(layout('Mine', [instance('a')])));
    moveSavedPine(saved, PINE_MIGRATION);
    expect(layouts.get(kept.id)?.charts[0]?.pineInstances).toEqual([
      { ...instance('a'), styleOverrides: { 'plot.0.color': 'ff0000ff' }, engine: PINE_ENGINE },
    ]);
  });
});
