// Ported from DegenView src/ui/drawing/layer/tests/mod.rs (the toolbar and the menu),
// src/ui/drawing/properties/tests.rs (`escape_cancels_and_return_applies_the_working_copy`,
// `every_page_of_every_tool_draws`) and src/workspace/drawing/mod.rs
// (`one_properties_dialog_at_a_time_and_none_for_a_locked_drawing`) (GPL-3.0-only).
// What floats over a selection on the real chart page: the toolbar and its quick settings, the
// drawing's menu on a right-click, and the properties dialog with its working copy.
import type { Point, Projection } from '@md/chart/api';
import { toolSpec } from '@md/core/drawing/style';
import { pointOf } from '@md/drawings/framework';
import {
  type Drawing,
  type StoredDrawing,
  V1_ANCHOR_RULES,
  V1_DRAWING_TOOL_IDS,
  type V1DrawingToolId,
} from '@md/protocol/drawing';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../app/store.ts';
import {
  button,
  cleanup,
  click,
  FakeWebSocket,
  hasText,
  settle,
  viewport,
} from '../../app/testing.tsx';
import { toolContextOf } from './place.ts';
import { useDrawingToolsUi } from './prefs.ts';
import { PROPERTY_TAB_TITLES, propertyTabs } from './properties.ts';
import {
  anchorsAt,
  appear,
  charted,
  doubleClickChart,
  lineAt,
  newest,
  openingView,
  openUntil,
  POINTS,
  pointerDown,
  press,
  renderDrawingPage,
  rightClickChart,
  saved,
  serverWith,
} from './testing.tsx';

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  useAppStore.getState().setTheme('dark');
  localStorage.clear();
  useDrawingToolsUi.getState().reload();
});
afterEach(cleanup);
// A page takes real time to open (its code is a dynamic import), and a loop opens one per tool.
vi.setConfig({ testTimeout: 60_000 });

const P0 = POINTS[0] as Point;
const P1 = POINTS[1] as Point;
const MIDDLE = { x: (P0.x + P1.x) / 2, y: (P0.y + P1.y) / 2 };

/** A page whose chart holds what `make` builds, with `selected` selected. */
async function page(
  make: (probe: Projection) => StoredDrawing[] = (probe) => [lineAt(probe, 'line', P0, P1)],
  selected: readonly string[] = ['line'],
) {
  const probe = await openingView();
  const drawings = make(probe);
  const made = await renderDrawingPage({ server: serverWith(drawings) });
  if (selected.length > 0) {
    await act(async () => made.rig().engine.selectDrawings(selected));
    await settle(2);
  }
  return made;
}

const toolbar = () => document.querySelector<HTMLElement>('[role="toolbar"][aria-label="Drawing"]');
const menu = () => document.querySelector<HTMLElement>('[role="menu"][aria-label="Drawing"]');
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

function row(label: string): Promise<HTMLElement> {
  return appear(() =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (each) => each.textContent?.startsWith(label) === true,
    ),
  );
}

/** Opens the toolbar's line colour panel, unless it is open, and waits for its swatches. */
async function openColors(): Promise<void> {
  const swatch = () => document.querySelector('[aria-label="#ff9800"]');
  await openUntil(() => click(button('Line color')), swatch);
}

/** A drawing of `tool` on the points, with as many anchors as it holds. */
function sample(probe: Projection, tool: V1DrawingToolId, id = 'line'): Drawing {
  const anchors = anchorsAt(probe, POINTS);
  const count = Math.min(Math.max(V1_ANCHOR_RULES[tool].min, 2), V1_ANCHOR_RULES[tool].max);
  return {
    id,
    tool,
    anchors: anchors.slice(0, count),
    ...(tool === 'text' ? { text: 'note' } : {}),
  };
}

describe('the toolbar (layer/tests/mod.rs)', () => {
  it('the_toolbar_floats_over_a_selection_only_while_nothing_is_in_progress', async () => {
    const made = await page();
    const bar = toolbar();
    expect(bar, 'a selected drawing has its toolbar').not.toBeNull();
    // Clear of the shape, above it (there is room), inside the plot.
    const top = Number.parseFloat(bar?.style.top ?? 'NaN');
    expect(top).toBeLessThanOrEqual(P0.y - 8 + 0.5);
    expect(bar?.style.transform).toBe('translateY(-100%)');
    const { plot } = made.rig().frame();
    const left = Number.parseFloat(bar?.style.left ?? 'NaN');
    expect(left).toBeGreaterThanOrEqual(plot.x);
    // A press held on the chart hides it; so does an open menu, the editor and the dialog.
    const host = document.querySelector('[role="application"]') as HTMLElement;
    await act(async () => {
      host.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(toolbar(), 'nothing floats over a gesture in progress').toBeNull();
    await act(async () => {
      globalThis.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
    expect(toolbar()).not.toBeNull();
    // No selection, no toolbar.
    await act(async () => made.rig().engine.selectDrawings([]));
    await settle(2);
    expect(toolbar()).toBeNull();
  });

  it('goes under a selection with no room above it', async () => {
    await page((probe) => [lineAt(probe, 'line', { x: 200, y: 30 }, { x: 420, y: 60 })]);
    expect(toolbar()?.style.transform).toBe('');
  });

  it('every_placed_tool_gets_a_toolbar_with_its_own_quick_settings', async () => {
    for (const tool of V1_DRAWING_TOOL_IDS) {
      await page((probe) => [sample(probe, tool)]);
      expect(toolbar(), tool).not.toBeNull();
      expect(button('Settings'), tool).toBeDefined();
      const has = (label: string) => toolbar()?.querySelector(`[aria-label="${label}"]`) !== null;
      expect(has('Line width'), `${tool} width`).toBe(tool !== 'text' && tool !== 'price_label');
      expect(has('Fill color'), `${tool} fill`).toBe(
        ![
          'trend_line',
          'ray',
          'extended_line',
          'horizontal_line',
          'horizontal_ray',
          'vertical_line',
          'crossline',
          'path',
          'brush',
          'arrow',
          'long_position',
          'short_position',
        ].includes(tool),
      );
      expect(has('Compact'), `${tool} position`).toBe(
        tool === 'long_position' || tool === 'short_position',
      );
      cleanup();
      FakeWebSocket.reset();
    }
    expect(toolSpec('text').label).toBe('Text');
  });

  it('restyles from the toolbar in one step, and undo takes it back', async () => {
    const made = await page();
    await pointerDown(button('Line width'));
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
        (each) => each.textContent === '4 px',
      ) as HTMLElement,
    );
    expect(newest(made).style?.stroke?.width).toBe(4);
    // A pause between picks: restyles of one drawing within the window are one step.
    made.clock.now += 1_000;
    await pointerDown(button('Line style'));
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
        (each) => each.textContent === 'Dashed',
      ) as HTMLElement,
    );
    expect(newest(made).style?.stroke?.dash).toBe('dashed');
    made.clock.now += 1_000;
    await openColors();
    await click(button('#f23645'));
    expect(newest(made).style?.stroke?.color).toBe(0xf23645ff);
    await press({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(newest(made).style?.stroke?.color, 'one step each').not.toBe(0xf23645ff);
    expect(newest(made).style?.stroke?.dash).toBe('dashed');
    await saved(made);
    expect(made.server.set().drawings[0]).toEqual(newest(made));
    // Picks made in a burst are one step: undo takes them back together.
    made.clock.now += 1_000;
    const before = newest(made).style?.stroke?.color;
    await openColors();
    await click(button('#ff9800'));
    await click(button('#4caf50'));
    expect(newest(made).style?.stroke?.color).toBe(0x4caf50ff);
    await press({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(newest(made).style?.stroke?.color).toBe(before);
  });

  it('locks, hides, duplicates and deletes from the toolbar', async () => {
    const made = await page();
    await click(button('Lock'));
    expect(newest(made).locked).toBe(true);
    // A locked drawing offers only the lock, hiding, copying and deleting.
    expect(toolbar()?.querySelector('[aria-label="Settings"]')).toBeNull();
    expect(toolbar()?.querySelector('[aria-label="Line width"]')).toBeNull();
    await click(button('Unlock'));
    expect(newest(made).locked).toBeUndefined();
    await click(button('Duplicate'));
    expect(charted(made)).toHaveLength(2);
    expect(made.rig().frame().drawings.selected, 'the copy is selected').toEqual([newest(made).id]);
    await click(button('Delete'));
    expect(charted(made)).toHaveLength(1);
    await act(async () => made.rig().engine.selectDrawings(['line']));
    await settle(2);
    await click(button('Hide'));
    expect((charted(made)[0] as Drawing).hidden).toBe(true);
    expect(toolbar(), 'hidden, it is no longer selected').toBeNull();
  });

  it('settings_ask_for_the_dialog_and_a_locked_drawing_has_none', async () => {
    await page(
      (probe) => [
        lineAt(probe, 'a', P0, P1),
        lineAt(probe, 'b', { x: 200, y: 300 }, { x: 420, y: 340 }),
      ],
      ['a'],
    );
    await click(button('Settings'));
    expect(dialog()?.textContent).toContain('Trend line');
    await click(button('Cancel'));
    cleanup();
    FakeWebSocket.reset();
    const two = await page(
      (probe) => [
        lineAt(probe, 'a', P0, P1),
        lineAt(probe, 'b', { x: 200, y: 300 }, { x: 420, y: 340 }),
      ],
      ['a', 'b'],
    );
    expect(toolbar()?.querySelector('[aria-label="Settings"]'), 'one drawing at a time').toBeNull();
    expect(two.rig().frame().drawings.selected).toEqual(['a', 'b']);
  });
});

describe('the menu (layer/tests/mod.rs)', () => {
  it('right_click_opens_a_menu_on_a_drawing_and_reports_the_background_for_the_chart_menu', async () => {
    const made = await page((probe) => [lineAt(probe, 'line', P0, P1)], []);
    await rightClickChart(made, MIDDLE);
    expect(menu()).not.toBeNull();
    expect(
      made.rig().frame().drawings.selected,
      'the drawing under the pointer is selected',
    ).toEqual(['line']);
    expect(toolbar(), 'the toolbar gives way to the menu').toBeNull();
    // Escape closes the menu and nothing else.
    await press({ key: 'Escape', code: 'Escape' }, menu() as HTMLElement);
    expect(menu()).toBeNull();
    expect(made.rig().frame().drawings.selected).toEqual(['line']);
    // Empty chart is the chart's menu: none of the drawing's.
    await rightClickChart(made, { x: 600, y: 400 });
    expect(menu()).toBeNull();
    await saved(made);
    expect(made.server.puts, 'opening and closing menus edits nothing').toEqual([]);
  });

  it('right_click_does_nothing_while_drawing_with_a_tool', async () => {
    const made = await page((probe) => [lineAt(probe, 'line', P0, P1)], []);
    await click(button('Brush'));
    await rightClickChart(made, MIDDLE);
    expect(menu()).toBeNull();
  });

  it('acts from the menu: settings, duplicate, the stack, lock, hide and delete', async () => {
    const made = await page(
      (probe) => [
        lineAt(probe, 'a', P0, P1),
        lineAt(probe, 'b', { x: 200, y: 300 }, { x: 420, y: 340 }),
      ],
      [],
    );
    await rightClickChart(made, MIDDLE);
    await click(await row('Bring to front'));
    expect(charted(made).map((each) => each.id)).toEqual(['b', 'a']);
    await rightClickChart(made, MIDDLE);
    await click(await row('Send backward'));
    expect(charted(made).map((each) => each.id)).toEqual(['a', 'b']);
    await rightClickChart(made, MIDDLE);
    expect((await row('Duplicate')).textContent).toContain('Ctrl+D');
    await click(await row('Copy style'));
    await rightClickChart(made, { x: 310, y: 320 });
    expect((await row('Paste style')).getAttribute('data-disabled')).toBeNull();
    await click(await row('Lock'));
    expect((charted(made)[1] as Drawing).locked).toBe(true);
    await rightClickChart(made, { x: 310, y: 320 });
    expect((await row('Settings')).getAttribute('data-disabled'), 'a locked drawing has none').toBe(
      '',
    );
    expect((await row('Delete')).getAttribute('data-disabled')).toBe('');
    await press({ key: 'Escape', code: 'Escape' }, menu() as HTMLElement);
    await rightClickChart(made, MIDDLE);
    await click(await row('Settings'));
    expect(dialog()?.textContent).toContain('Trend line');
  });

  it('the_menu_adds_and_removes_vertices_of_a_path', async () => {
    const made = await page(
      (probe) => [
        { id: 'path', tool: 'path', anchors: anchorsAt(probe, [P0, P1, POINTS[2] as Point]) },
      ],
      [],
    );
    const midpoint = { x: (P0.x + P1.x) / 2, y: (P0.y + P1.y) / 2 };
    await rightClickChart(made, midpoint);
    expect((await row('Remove vertex')).getAttribute('data-disabled'), 'on the body').toBe('');
    await click(await row('Add vertex here'));
    const path = newest(made);
    expect(path.anchors).toHaveLength(4);
    const ctx = toolContextOf(made.rig().frame());
    const inserted = pointOf(path.anchors[1] as Drawing['anchors'][number], ctx);
    expect(Math.hypot(inserted.x - midpoint.x, inserted.y - midpoint.y)).toBeLessThan(2);
    // On a vertex: it can go, and nothing is added there.
    await rightClickChart(made, inserted);
    expect((await row('Add vertex here')).getAttribute('data-disabled')).toBe('');
    await click(await row('Remove vertex'));
    expect(newest(made).anchors).toHaveLength(3);
  });
});

describe('the properties dialog (properties/tests.rs)', () => {
  it('escape_cancels_and_return_applies_the_working_copy', async () => {
    const made = await page((probe) => [sample(probe, 'rectangle')], []);
    const corner = { x: (P0.x + P1.x) / 2, y: P0.y };
    await doubleClickChart(made, corner);
    expect(dialog()).not.toBeNull();
    // The working copy shows on the chart; the drawing is not changed until OK.
    await click(
      [...(dialog()?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].find(
        (each) => each.textContent === 'Text',
      ) as HTMLElement,
    );
    const field = dialog()?.querySelector('textarea') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(field, 'edited');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect((made.rig().frame().drawings.list[0] as Drawing).text, 'shown live').toBe('edited');
    expect(made.server.set().drawings[0]).not.toHaveProperty('text');
    await press({ key: 'Escape', code: 'Escape' }, dialog() as HTMLElement);
    expect(dialog()).toBeNull();
    expect(newest(made).text, 'Cancel throws it away').toBeUndefined();
    // Return applies it, as one step.
    await doubleClickChart(made, corner);
    await click(
      [...(dialog()?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].find(
        (each) => each.textContent === 'Text',
      ) as HTMLElement,
    );
    const again = dialog()?.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      setter?.call(again, 'edited');
      again.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press({ key: 'Enter', code: 'Enter' }, dialog() as HTMLElement);
    expect(dialog()).toBeNull();
    expect(newest(made).text).toBe('edited');
    expect(newest(made).id).toBe('line');
    await press({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(newest(made).text).toBeUndefined();
  });

  it('every_page_of_every_tool_draws', async () => {
    for (const tool of V1_DRAWING_TOOL_IDS) {
      await page((probe) => [sample(probe, tool)]);
      await click(button('Settings'));
      const tabs = propertyTabs(tool);
      for (const tab of tabs) {
        if (tabs.length > 1) {
          await click(
            [...(dialog()?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].find(
              (each) => each.textContent === PROPERTY_TAB_TITLES[tab],
            ) as HTMLElement,
          );
        }
        const panel = dialog()?.querySelector('[role="tabpanel"]');
        expect(panel?.getAttribute('aria-label'), `${tool} ${tab}`).toBe(PROPERTY_TAB_TITLES[tab]);
        expect(panel?.children.length, `${tool} ${tab} has something`).toBeGreaterThan(0);
      }
      await click(button('OK'));
      expect(dialog(), tool).toBeNull();
      cleanup();
      FakeWebSocket.reset();
    }
  });

  it('keeps a change of the style and of the visibility as one step on OK', async () => {
    const made = await page();
    await click(button('Settings'));
    const width = dialog()?.querySelector<HTMLInputElement>('input[aria-label="Line width"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(width, '6');
      width?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(
      [...(dialog()?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].find(
        (each) => each.textContent === 'Visibility',
      ) as HTMLElement,
    );
    const days = [...(dialog()?.querySelectorAll('label') ?? [])].find(
      (label) => label.textContent === 'Daily candles',
    );
    await click(document.getElementById(days?.htmlFor ?? '') as HTMLElement);
    await click(button('OK'));
    expect(newest(made).style?.stroke?.width).toBe(6);
    expect(newest(made).visibility).toEqual({ days: false });
    await press({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(newest(made).style?.stroke?.width, 'one step').not.toBe(6);
    expect(newest(made).visibility).toBeUndefined();
  });

  it('one_properties_dialog_at_a_time_and_none_for_a_locked_drawing', async () => {
    const made = await page(
      (probe) => [
        lineAt(probe, 'a', P0, P1),
        lineAt(probe, 'b', { x: 200, y: 300 }, { x: 420, y: 340 }, { locked: true }),
      ],
      [],
    );
    await doubleClickChart(made, { x: 310, y: 320 });
    expect(dialog(), 'a locked drawing is not edited').toBeNull();
    // A quarter of the way along: the middle is where its "Add text" invites a click.
    await doubleClickChart(made, { x: P0.x + (P1.x - P0.x) / 4, y: P0.y + (P1.y - P0.y) / 4 });
    expect(dialog()?.textContent).toContain('Trend line');
    // A second request (a Return meant for the dialog) leaves the open one, and its edits.
    await click(
      [...(dialog()?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].find(
        (each) => each.textContent === 'Text',
      ) as HTMLElement,
    );
    const field = dialog()?.querySelector('textarea') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(field, 'edited');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press({ key: 'Enter', code: 'Enter' }, field);
    expect(dialog()?.querySelector('textarea')?.value).toBe('edited');
    expect(hasText('Changes show on the chart; OK keeps them')).toBe(true);
  });
});
