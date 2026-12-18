// Ported from DegenView src/ui/chart/buttons.rs (tests) (GPL-3.0-only).
// The navigation and pane buttons: where they sit, which state each one shows, that a group
// fades and only takes presses once it can be seen, what each button does to the chart, and the
// pane title they bring with them.
import { DEFAULT_VIEWPORT } from '@md/core/chart/viewport';
import type { CanvasSettings } from '@md/protocol/layout';
import { DEFAULT_VISIBLE_BARS } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import type { DisplayOp, PineOutputView, Rect } from '../api/index.ts';
import { gather, paintAll } from '../engine/testing.ts';
import {
  BUTTON,
  expanded,
  FADE_MS,
  Fade,
  GAP,
  groupWidth,
  INSET,
  NAV_ACTIONS,
  NAV_LABELS,
  navigationFits,
  navigationRects,
  paneButtons,
  paneButtonsFit,
  paneRects,
  TOUCH_HOVER_MS,
} from './buttons.ts';
import { Rig } from './testing.ts';

const plot: Rect = { x: 20, y: 30, width: 600, height: 320 };

function containsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

function centre(rect: Rect | undefined): { x: number; y: number } {
  if (rect === undefined) throw new Error('no such button');
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

it('navigation_sits_at_the_bottom_left_inside_the_plot', () => {
  const { pill, buttons } = navigationRects(plot);
  expect(containsRect(plot, pill)).toBe(true);
  expect(pill.x).toBe(plot.x + INSET);
  expect(pill.y + pill.height).toBe(plot.y + plot.height - INSET);
  for (let index = 1; index < buttons.length; index += 1) {
    const [a, b] = [buttons[index - 1], buttons[index]];
    if (a === undefined || b === undefined) throw new Error('five buttons');
    expect(Math.abs(b.x - (a.x + a.width) - GAP)).toBeLessThan(1e-4);
    expect([a.width, a.height]).toEqual([BUTTON, BUTTON]);
  }
  expect(containsRect(pill, buttons[0] as Rect) && containsRect(pill, buttons[4] as Rect)).toBe(
    true,
  );
});

it('navigation_is_left_out_of_a_plot_too_small_for_it', () => {
  expect(navigationFits(plot)).toBe(true);
  expect(navigationFits({ x: 0, y: 0, width: 100, height: 320 })).toBe(false);
  expect(navigationFits({ x: 0, y: 0, width: 600, height: 40 })).toBe(false);
  expect(navigationFits({ x: 0, y: 0, width: 0, height: 0 })).toBe(false);
});

it('pane_buttons_sit_in_the_panes_top_right_corner', () => {
  const pane: Rect = { x: 20, y: 400, width: 600, height: 90 };
  const right = 520;
  expect(paneButtonsFit(pane, right)).toBe(true);
  const { pill, buttons } = paneRects(pane, right);
  expect(containsRect(pane, pill)).toBe(true);
  expect(pill.x + pill.width).toBeLessThan(right);
  expect(pill.y).toBeGreaterThanOrEqual(pane.y);
  expect(containsRect(pill, buttons[4] as Rect)).toBe(true);
  // A collapsed pane's strip is just tall enough.
  const strip: Rect = { x: 20, y: 400, width: 600, height: 24 };
  expect(paneButtonsFit(strip, right)).toBe(true);
  expect(paneRects(strip, right).pill.height).toBeLessThanOrEqual(strip.height);
  expect(paneButtonsFit({ x: 0, y: 0, width: 100, height: 90 }, 100)).toBe(false);
});

it('pane_buttons_switch_with_the_panes_state', () => {
  const normal = { canMoveUp: false, canMoveDown: true, collapsed: false, maximized: false };
  const buttons = paneButtons(normal);
  expect(buttons[0]?.enabled === false && buttons[1]?.enabled, 'the first pane cannot go up').toBe(
    true,
  );
  expect(buttons[2]?.label).toBe('Collapse pane');
  expect(buttons[3]?.label).toBe('Maximize pane');
  const collapsed = paneButtons({ ...normal, collapsed: true });
  expect(collapsed[2]?.label).toBe('Expand pane');
  expect(collapsed[3]?.enabled, 'a collapsed pane is expanded before it is maximized').toBe(false);
  const maximized = paneButtons({ ...normal, maximized: true });
  expect(maximized[3]?.label).toBe('Restore pane');
  expect(maximized[2]?.enabled).toBe(false);
  expect(maximized[4]?.enabled, 'a script can always be removed').toBe(true);
});

it('every_action_has_a_label', () => {
  for (const action of NAV_ACTIONS) expect(NAV_LABELS[action]).not.toBe('');
  expect(groupWidth(5)).toBe(5 * BUTTON + 4 * GAP + 4);
});

it('a_fade_moves_by_the_clock_and_turns_back_where_it_is', () => {
  const fade = new Fade(false, 0);
  expect(fade.value(1000), 'a first state is taken at once').toBe(0);
  fade.set(true, 1000);
  expect(fade.value(1000 + FADE_MS / 2)).toBeCloseTo(0.5, 6);
  expect(fade.settled(1000 + FADE_MS / 2)).toBe(false);
  fade.set(false, 1000 + FADE_MS / 2);
  expect(fade.value(1000 + FADE_MS / 2 + FADE_MS / 4), 'back from where it was').toBeCloseTo(
    0.25,
    6,
  );
  expect(fade.value(5000)).toBe(0);
  expect(fade.settled(5000)).toBe(true);
  expect(new Fade(true, 0).value(0)).toBe(1);
});

// MARK: On the chart

/** The navigation buttons of a rig's chart, once the pointer has been over it long enough. */
function shownNavigation(rig: Rig): readonly Rect[] {
  rig.send('move', rig.inPlot());
  rig.advance(FADE_MS * 2);
  return navigationRects(rig.frame().plot).buttons;
}

function click(rig: Rig, rect: Rect | undefined, kind: 'mouse' | 'touch' = 'mouse'): void {
  const at = centre(rect);
  rig.press(at, { kind });
  rig.release(at, { kind });
}

/** Sets the canvas, and lets a group the change brings in finish fading. */
function withCanvas(rig: Rig, canvas: CanvasSettings): void {
  rig.engine.setCanvas(canvas);
  rig.paint();
  rig.advance(FADE_MS * 2);
}

it('a_visible_group_reports_the_button_that_was_clicked_and_a_hidden_one_nothing', () => {
  for (const [visibility, zoomedOut] of [
    ['always', true],
    ['on_hover', true],
    ['never', false],
  ] as const) {
    const rig = new Rig();
    withCanvas(rig, { buttons: { navigation: visibility } });
    const buttons = shownNavigation(rig);
    click(rig, buttons[1]);
    expect(rig.visible() > DEFAULT_VISIBLE_BARS, visibility).toBe(zoomedOut);
  }
});

it('a_group_that_is_hover_only_stays_hidden_while_the_pointer_is_away', () => {
  const rig = new Rig();
  const { overlay } = rig.paint();
  rig.engine.repaint(['pointer']);
  expect(gather(rig.paint().overlay.displayList()).segments, 'nothing is drawn yet').toEqual([]);
  expect(overlay.displayList().length).toBeGreaterThanOrEqual(0);
  // The pointer reaching a button is over the chart: the group shows, and the click lands.
  const at = centre(navigationRects(rig.frame().plot).buttons[0]);
  rig.send('move', at);
  rig.advance(FADE_MS);
  rig.press(at);
  rig.release(at);
  expect(rig.visible(), 'zoomed in').toBeLessThan(DEFAULT_VISIBLE_BARS);
});

it('a_group_still_fading_in_takes_no_press_and_the_press_is_the_charts', () => {
  const rig = new Rig();
  const at = centre(navigationRects(rig.frame().plot).buttons[4]);
  rig.send('move', at);
  // Under half way in: the press goes to the chart, which pans.
  rig.press(at);
  rig.dragTo(at, { x: at.x + 60, y: at.y });
  rig.release({ x: at.x + 60, y: at.y });
  expect(rig.offset()).toBeGreaterThan(0);
});

it('each_navigation_button_moves_the_view_as_degenviews_do', () => {
  const rig = new Rig();
  withCanvas(rig, { buttons: { navigation: 'always' } });
  const buttons = navigationRects(rig.frame().plot).buttons;
  click(rig, buttons[0]);
  expect(rig.visible(), 'zoom in shows four fifths').toBe(96);
  click(rig, buttons[1]);
  expect(rig.visible(), 'zoom out shows five quarters').toBe(120);
  click(rig, buttons[2]);
  expect(rig.offset(), 'scroll left goes back a fifth of the bars').toBe(24);
  click(rig, buttons[3]);
  click(rig, buttons[3]);
  expect(rig.offset(), 'scroll right stops at the newest bar').toBe(0);
  rig.engine.moveViewport(
    { horizontal: { visible: 50, rightOffset: 30 }, vertical: { zoom: 2, manual: null } },
    'api',
  );
  rig.paint();
  click(rig, navigationRects(rig.frame().plot).buttons[4]);
  expect(rig.engine.viewport, 'reset puts both axes back').toEqual(DEFAULT_VIEWPORT);
  expect(rig.events('viewportChanged').at(-1)?.cause, 'a user move').toBe('user');
});

it('a_press_that_slides_off_its_button_clicks_nothing', () => {
  const rig = new Rig();
  withCanvas(rig, { buttons: { navigation: 'always' } });
  const at = centre(navigationRects(rig.frame().plot).buttons[0]);
  rig.press(at);
  rig.send('move', { x: at.x + 40, y: at.y - 60 });
  rig.release({ x: at.x + 40, y: at.y - 60 });
  expect(rig.engine.viewport, 'and it is no pan either').toEqual(DEFAULT_VIEWPORT);
});

it('the_group_is_drawn_flat_with_the_hovered_button_washed_and_named', () => {
  const rig = new Rig();
  const buttons = shownNavigation(rig);
  const at = centre(buttons[2]);
  rig.send('move', at);
  rig.engine.repaint(['pointer']);
  const list: readonly DisplayOp[] = rig.paint().overlay.displayList();
  const rounded = list.filter((op) => op.op === 'roundRect');
  // The pill's fill and its hairline, then the one hovered button's wash.
  expect(rounded.length).toBe(3);
  expect(
    list.some((op) => op.op === 'createLinearGradient'),
    'no gradient',
  ).toBe(false);
  const icons = gather(list).segments;
  expect(icons.length, 'five bare icons').toBeGreaterThanOrEqual(5);
  expect(rig.interaction.tooltip()).toBe('Scroll to the left');
  expect(rig.cursor()).toBe('pointer');
});

it('a_touch_brings_the_on_hover_buttons_up_and_they_fade_after_it_lifts', () => {
  const rig = new Rig();
  const at = rig.inPlot();
  rig.press(at, { kind: 'touch' });
  rig.release(at, { kind: 'touch' });
  rig.advance(FADE_MS * 2);
  // A second tap reaches a button.
  click(rig, navigationRects(rig.frame().plot).buttons[0], 'touch');
  expect(rig.visible()).toBe(96);
  rig.advance(TOUCH_HOVER_MS + FADE_MS * 2);
  rig.engine.repaint(['pointer']);
  expect(
    rig
      .paint()
      .overlay.displayList()
      .filter((op) => op.op === 'roundRect'),
    'faded away',
  ).toEqual([]);
});

it('expanded_grows_every_side', () => {
  expect(expanded({ x: 10, y: 20, width: 30, height: 40 }, 4)).toEqual({
    x: 6,
    y: 16,
    width: 38,
    height: 48,
  });
});

// MARK: Pane buttons

describe('pane buttons', () => {
  const output = { overlay: false, revision: 1 } as unknown as PineOutputView;

  function withPanes(count: number, collapsed = false): Rig {
    const rig = new Rig();
    for (let order = 0; order < count; order += 1) {
      rig.engine.setPine(`p${order}`, output, {
        name: `Script ${order}`,
        visible: true,
        visualOrder: 'script',
        paneCollapsed: collapsed,
        order,
      });
    }
    rig.paint();
    return rig;
  }

  function paneButtonRects(rig: Rig, index: number): readonly Rect[] {
    const frame = rig.frame();
    const pane = frame.panes[index];
    if (pane === undefined) throw new Error(`no pane ${index}`);
    return paneRects(pane.rect, frame.plot.x + frame.plot.width).buttons;
  }

  function hoverPane(rig: Rig, index: number): void {
    const pane = rig.frame().panes[index];
    if (pane === undefined) throw new Error(`no pane ${index}`);
    rig.send('move', { x: pane.rect.x + 100, y: pane.rect.y + pane.rect.height / 2 });
    rig.advance(FADE_MS * 2);
  }

  it('each_button_asks_the_app_for_its_action', () => {
    const rig = withPanes(2);
    hoverPane(rig, 1);
    click(rig, paneButtonRects(rig, 1)[0]);
    hoverPane(rig, 0);
    click(rig, paneButtonRects(rig, 0)[1]);
    hoverPane(rig, 0);
    click(rig, paneButtonRects(rig, 0)[2]);
    hoverPane(rig, 0);
    click(rig, paneButtonRects(rig, 0)[4]);
    expect(rig.events('paneAction')).toEqual([
      { instanceId: 'p1', action: 'move_up' },
      { instanceId: 'p0', action: 'move_down' },
      { instanceId: 'p0', action: 'toggle_collapse' },
      { instanceId: 'p0', action: 'remove' },
    ]);
  });

  it('a_button_that_cannot_act_does_nothing', () => {
    const rig = withPanes(2);
    hoverPane(rig, 0);
    click(rig, paneButtonRects(rig, 0)[0]);
    expect(rig.events('paneAction'), 'the first pane cannot go up').toEqual([]);
  });

  it('maximize_fills_the_chart_with_the_pane_and_restore_gives_it_back', () => {
    const rig = withPanes(1);
    hoverPane(rig, 0);
    click(rig, paneButtonRects(rig, 0)[3]);
    expect(rig.frame().panes[0]?.maximized).toBe(true);
    rig.advance(FADE_MS * 2);
    click(rig, paneButtonRects(rig, 0)[3]);
    expect(rig.frame().panes[0]?.maximized).toBe(false);
    expect(rig.events('paneAction'), 'maximizing is view state, not the app’s').toEqual([]);
  });

  it('a_collapsed_pane_keeps_its_buttons_even_when_they_are_off', () => {
    const rig = withPanes(1, true);
    withCanvas(rig, { buttons: { pane: 'never' } });
    rig.engine.repaint(['pointer']);
    expect(
      rig
        .paint()
        .overlay.displayList()
        .filter((op) => op.op === 'roundRect').length,
    ).toBeGreaterThan(0);
    click(rig, paneButtonRects(rig, 0)[2]);
    expect(rig.events('paneAction')).toEqual([{ instanceId: 'p0', action: 'toggle_collapse' }]);
  });

  it('the_title_shows_with_the_buttons_on_hover', () => {
    const rig = withPanes(1);
    const titles = () => {
      rig.engine.repaint(['pointer']);
      return gather(rig.paint().overlay.displayList()).texts.map((text) => text.text);
    };
    expect(titles()).toEqual([]);
    hoverPane(rig, 0);
    expect(titles()).toEqual(['Script 0']);
    rig.send('move', rig.inPlot());
    rig.advance(FADE_MS * 2);
    expect(titles(), 'off the pane, gone').toEqual([]);
  });

  it('a_pane_too_narrow_for_its_buttons_shows_no_title', () => {
    const rig = withPanes(1);
    withCanvas(rig, { buttons: { pane: 'always' } });
    const sceneTexts = () =>
      gather(paintAll(rig.engine).scene.displayList()).texts.map((text) => text.text);
    expect(sceneTexts(), 'the engine titles a pane whose buttons always show').toContain(
      'Script 0',
    );
    rig.engine.resize({ cssWidth: 230, cssHeight: 520, dpr: 1 });
    const frame = rig.frame();
    const pane = frame.panes[0];
    if (pane === undefined) throw new Error('a pane');
    expect(paneButtonsFit(pane.rect, frame.plot.x + frame.plot.width)).toBe(false);
    expect(sceneTexts(), 'no room for the buttons, no title').not.toContain('Script 0');
  });
});
