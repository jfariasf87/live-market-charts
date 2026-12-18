// Ported from DegenView src/ui/chart/indicator_strip.rs (tests) and src/ui/chart/card/
// canvas_tests.rs (`pane_buttons_move_collapse_maximize_and_remove_the_right_script`)
// (GPL-3.0-only); the chart page's own tests after them are ours.
// The chips over the chart, the pane buttons, and the scripts on the chart page end to end: added
// from the picker, run on the history and the live bars by the real engine, kept across a reload
// and a change of market, hidden, removed, failing and tried again.
import type { PineInstanceConfig } from '@md/protocol/layout';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  button,
  cleanup,
  click,
  FakeWebSocket,
  hasText,
  type,
  viewport,
} from '../../app/testing.tsx';
import { bar, bars, openMenu, pageOf } from '../chart/testing.tsx';
import type { InstanceStatus } from '../pine-runtime/runtime.ts';
import { instance, type TestEngine } from '../pine-runtime/testing.ts';
import { applyPaneAction, paneIds } from './panes.ts';
import { useIndicatorsStore } from './store.ts';
import {
  controlButtons,
  foldItems,
  markOf,
  removeAction,
  type StripItem,
  stripItems,
  VISIBLE_CHIP_LIMIT,
} from './strip.ts';
import {
  chips,
  closesOf,
  plotted,
  press,
  reloadIndicators,
  renderIndicators,
  searchField,
  settled,
} from './testing.tsx';

beforeEach(() => {
  viewport(1100);
  FakeWebSocket.reset();
  localStorage.clear();
  reloadIndicators();
});
afterEach(cleanup);

const PLAIN = '//@version=6\nindicator("Plain", overlay = true)\nplot(close)\n';

function bare(id: string, visible = true): StripItem {
  return { id, title: 'x', visible, problem: null, busy: false };
}

function status(overlay: boolean): InstanceStatus {
  return {
    epoch: 1,
    busy: false,
    problem: null,
    declaration: {
      scriptType: 'indicator',
      pineVersion: 6,
      title: '',
      shortTitle: null,
      overlay,
      format: null,
      precision: null,
      maxBarsBack: null,
      maxLinesCount: null,
      maxLabelsCount: null,
      maxBoxesCount: null,
      maxPolylinesCount: null,
      behindChart: null,
      strategy: null,
    },
  };
}

describe('the strip (indicator_strip.rs)', () => {
  it('strip_contains_hidden_built_ins_and_applied_scripts', () => {
    const items = stripItems(
      [instance('a', PLAIN, { name: 'My script' }), instance('b', PLAIN, { visible: false })],
      new Map(),
    );
    expect(items.map((item) => item.id)).toEqual(['b', 'a']);
    expect(items[0]?.visible).toBe(false);
  });

  it('the_newest_script_is_leftmost_and_the_oldest_folds_first', () => {
    const scripts = [1, 2, 3, 4].map((n) => instance(`s${n}`, PLAIN, { name: `Script ${n}` }));
    const items = stripItems(scripts, new Map());
    expect(items.map((item) => item.id)).toEqual(['s4', 's3', 's2', 's1']);
    // Only the first VISIBLE_CHIP_LIMIT are drawn; the rest, the oldest, are in the pill.
    const { chips: drawn, folded } = foldItems(items);
    expect(drawn).toHaveLength(VISIBLE_CHIP_LIMIT);
    expect(folded.map((item) => item.id)).toEqual(['s1']);
  });

  it('the_x_removes_a_built_in_or_a_script_and_every_chip_has_one', async () => {
    expect(removeAction(bare('7'))).toEqual({ kind: 'remove', id: '7' });
    await renderWith([
      instance('a', PLAIN, { name: 'One' }),
      instance('b', PLAIN, { name: 'Two' }),
    ]);
    expect(button('Remove One')).toBeDefined();
    expect(button('Remove Two')).toBeDefined();
  });

  it('clicking_the_count_pill_opens_a_list_with_every_indicator_and_its_controls', async () => {
    const scripts = ['Squeeze Momentum', 'B', 'C', 'D'].map((name, n) =>
      instance(`s${n}`, PLAIN, { name }),
    );
    await renderWith(scripts);
    expect(chips()).toEqual(['D', 'C', 'B']);
    await openMenu(button('1 more indicator'));
    for (const wanted of ['Indicators', 'Squeeze Momentum']) {
      expect(hasText(wanted)).toBe(true);
    }
    expect(useIndicatorsStore.getState().instances).toEqual(scripts);
  });

  it('a_failure_outranks_a_run_in_progress_and_each_takes_room', () => {
    const item = bare('1');
    expect(markOf(item)).toBeNull();
    expect(markOf({ ...item, busy: true })).toBe('busy');
    const failed = {
      ...item,
      busy: true,
      problem: { kind: 'runtime', message: 'x', diagnostic: null, retry: false },
    } as const;
    expect(markOf(failed)).toBe('warning');
  });

  it('chip_titles_and_controls_follow_the_indicator', () => {
    expect(controlButtons(bare('1'))).toHaveLength(2);
    expect(controlButtons(bare('1'))[1]?.action).toEqual({ kind: 'settings', id: '1' });
    expect(controlButtons(bare('1', true))[0]?.label).toBe('Hide');
    expect(controlButtons(bare('1', false))[0]).toEqual({
      label: 'Show',
      action: { kind: 'toggle_visible', id: '1' },
    });
  });
});

describe('the pane buttons (card/canvas_tests.rs)', () => {
  it('pane_buttons_move_collapse_maximize_and_remove_the_right_script', () => {
    let instances: readonly PineInstanceConfig[] = [
      instance('p', PLAIN, { name: 'Pane' }),
      instance('o', PLAIN, { name: 'Overlay' }),
      instance('s', PLAIN, { name: 'Second' }),
    ];
    const statuses = new Map([
      ['p', status(false)],
      ['o', status(true)],
      ['s', status(false)],
    ]);
    const names = () => instances.map((each) => each.name);
    const act_ = (
      instanceId: string,
      action: 'move_up' | 'move_down' | 'toggle_collapse' | 'remove',
    ) => {
      instances = applyPaneAction(instances, paneIds(instances, statuses), { instanceId, action });
    };
    expect(paneIds(instances, statuses)).toEqual(['p', 's']);
    act_('p', 'move_down');
    expect(names()).toEqual(['Overlay', 'Second', 'Pane']);
    act_('p', 'move_up');
    expect(names()).toEqual(['Overlay', 'Pane', 'Second']);
    // Moving the first pane up, or the last down, changes nothing.
    act_('p', 'move_up');
    act_('s', 'move_down');
    expect(names()).toEqual(['Overlay', 'Pane', 'Second']);
    act_('s', 'toggle_collapse');
    expect(instances.find((each) => each.id === 's')?.paneCollapsed).toBe(true);
    expect(instances.find((each) => each.id === 'p')?.paneCollapsed).toBe(false);
    expect(instances).toHaveLength(3);
    act_('p', 'remove');
    expect(names()).toEqual(['Overlay', 'Second']);
  });
});

/** The rows of the menu that is open. */
function menuItems(): string[] {
  return [...document.querySelectorAll('[role="menuitem"]')].map(
    (item) => item.textContent?.trim() ?? '',
  );
}

/** The chart page with `instances` on its chart from the start. */
async function renderWith(
  instances: readonly PineInstanceConfig[],
  setupEngine?: (pine: TestEngine) => void,
) {
  localStorage.setItem('md.chart.pineInstances', JSON.stringify(instances));
  const page = await renderIndicators(undefined, undefined, setupEngine);
  await settled();
  return page;
}

/** The server sends a live bar of the chart's market. */
async function live(index: number, change = {}) {
  await act(async () =>
    FakeWebSocket.last().receive({
      type: 'bar',
      id: 'b1',
      candle: bar(index, change),
      final: false,
    }),
  );
  await settled();
}

describe('indicators on the chart page (ours)', () => {
  it('a pick runs on the chart’s bars, live bars run it again, and its chip shows', async () => {
    const page = await renderIndicators();
    await click(button('Indicators'));
    await settled();
    await type(searchField() as HTMLInputElement, 'alpha');
    await press('Enter');
    await settled();
    expect(chips()).toEqual(['Alpha Script']);
    expect(plotted(page.engine(), 'Alpha Script')).toEqual(closesOf(0, 30).map((c) => c * 2));
    await live(29, { close: 500 });
    expect(plotted(page.engine(), 'Alpha Script').at(-1)).toBe(1000);
    await live(30);
    expect(plotted(page.engine(), 'Alpha Script')).toHaveLength(31);
  });

  it('the chart’s scripts come back after a reload and stay through a change of market', async () => {
    await renderWith([instance('a', PLAIN, { name: 'Plain' })]);
    expect(chips()).toEqual(['Plain']);
    cleanup();
    reloadIndicators();
    FakeWebSocket.reset();
    const page = await renderIndicators();
    expect(chips()).toEqual(['Plain']);
    expect(plotted(page.engine(), 'Plain')).toEqual(closesOf(0, 30));
    await act(async () => {
      await page.router.navigate('/chart?source=binance&symbol=ETHUSDT&timeframe=1h&type=candles');
    });
    await settled();
    page.server.only().answer(
      pageOf(
        bars(0, 12).map((each) => ({ ...each, close: each.close * 3 })),
        true,
      ),
    );
    await settled();
    expect(chips()).toEqual(['Plain']);
    expect(plotted(page.engine(), 'Plain')).toEqual(closesOf(0, 12).map((c) => c * 3));
    expect(page.pine.count('createFeed')).toBe(2);
  });

  it('the eye hides a script, which stops running; the x takes it off the chart', async () => {
    const page = await renderWith([instance('a', PLAIN, { name: 'Plain' })]);
    await click(button('Hide Plain'));
    await settled();
    expect(useIndicatorsStore.getState().instances[0]?.visible).toBe(false);
    expect(page.engine().frame().pine).toHaveLength(0);
    expect(chips()).toEqual(['Plain']);
    await click(button('Show Plain'));
    await settled();
    expect(plotted(page.engine(), 'Plain')).toEqual(closesOf(0, 30));
    await click(button('Remove Plain'));
    await settled();
    expect(useIndicatorsStore.getState().instances).toEqual([]);
    expect(chips()).toEqual([]);
    expect(page.engine().frame().pine).toHaveLength(0);
  });

  it('a script that fails says why on its chip; one that crashed is tried again', async () => {
    // The engine's own failure (`failed: trap`), which the test engine answers for this source.
    const crash = '//@version=6\nindicator("Crash", overlay = true)\nplot(close)\n';
    const broken = '//@version=6\nindicator("Broken")\nplot(close / nothing_here())\n';
    const page = await renderWith(
      [instance('c', crash, { name: 'Crash' }), instance('b', broken, { name: 'Broken' })],
      (pine) =>
        pine.answerSource(crash, {
          kind: 'failed',
          failure: { code: 'trap', message: 'the engine failed' },
        }),
    );
    expect(button('Broken, failed')).toBeDefined();
    await openMenu(button('Broken, failed'));
    expect(hasText(/^The script doesn’t compile\. Line 3:/)).toBe(true);
    // A script that does not compile waits for a new source, not for Try again.
    expect(menuItems()).not.toContain('Try again');
    expect(menuItems()).toContain('Remove');
    await press('Escape');
    await openMenu(button('Crash, failed'));
    expect(hasText('The script crashed the Pine engine. The other indicators kept running.')).toBe(
      true,
    );
    const made = page.pine.count('createInstance');
    expect(menuItems()).toContain('Try again');
    const retry = [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent === 'Try again',
    );
    await click(retry as HTMLElement);
    await settled();
    expect(page.pine.count('createInstance')).toBe(made + 1);
  });

  it('a pane’s buttons reorder, fold and remove its script', async () => {
    const pane = '//@version=6\nindicator("Pane")\nplot(close)\n';
    const page = await renderWith([
      instance('p', pane, { name: 'First' }),
      instance('q', pane, { name: 'Second' }),
    ]);
    const emit = (instanceId: string, action: 'move_down' | 'toggle_collapse' | 'remove') =>
      act(async () => page.engine().emit('paneAction', { instanceId, action }));
    await emit('p', 'move_down');
    await settled();
    expect(useIndicatorsStore.getState().instances.map((each) => each.name)).toEqual([
      'Second',
      'First',
    ]);
    await emit('p', 'toggle_collapse');
    await settled();
    expect(useIndicatorsStore.getState().instances[1]?.paneCollapsed).toBe(true);
    expect(
      page
        .engine()
        .frame()
        .pine.find((each) => each.instanceId === 'p')?.placement.paneCollapsed,
    ).toBe(true);
    await emit('q', 'remove');
    await settled();
    expect(chips()).toEqual(['First']);
  });

  it('only the chips and the pill take the pointer: the chart keeps it beside them, its crosshair too', async () => {
    const overlay = '//@version=6\nindicator("Overlay", overlay=true)\nplot(close)\n';
    await renderWith(
      ['p', 'q', 'r', 's'].map((id) => instance(id, overlay, { name: id.toUpperCase() })),
    );
    // The strip spans the chart's width; the chips and the "+1" pill are on its left.
    const strip = document.querySelector<HTMLElement>('[aria-label="Indicators on the chart"]');
    expect(strip?.classList.contains('pointer-events-none')).toBe(true);
    expect(strip?.closest('.absolute')?.classList.contains('pointer-events-none')).toBe(true);
    const items = [...(strip?.children ?? [])];
    expect(items.map((item) => item.textContent?.trim())).toEqual(['S', 'R', 'Q', '+1']);
    for (const item of items) {
      expect(item.classList.contains('pointer-events-auto'), item.textContent ?? '').toBe(true);
    }
  });

  it('the strip sits under the chart’s legend, the bars under both, and it does not slide', async () => {
    const overlay = '//@version=6\nindicator("Overlay", overlay=true)\nplot(close)\n';
    const page = await renderWith([instance('p', overlay, { name: 'First' })]);
    const strip = (): HTMLElement | null =>
      document
        .querySelector('[aria-label="Indicators on the chart"]')
        ?.closest<HTMLElement>('.absolute') ?? null;
    // A chart without a legend: the strip at its top, the bars under it.
    expect(strip()?.style.top).toBe('6px');
    expect(page.engine().frame().topInset).toBe(6 + 6);
    // The legend says where its place ends: the strip goes under it, and the bars under the strip.
    await act(async () => page.engine().setLegendBottom(40));
    expect(strip()?.style.top).toBe('44px');
    expect(page.engine().frame().topInset).toBe(44 + 6);
    // It is put there, not slid there: a pointer on the way to a chip finds it where it is.
    expect(strip()?.className).not.toMatch(/transition/);
    // Its readout turned off, the legend keeps no place: the strip goes back up.
    await act(async () => page.engine().setLegendBottom(0));
    expect(strip()?.style.top).toBe('6px');
    expect(page.engine().frame().topInset).toBe(6 + 6);
  });
});
