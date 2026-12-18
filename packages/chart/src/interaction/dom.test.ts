// The browser glue: DOM pointer events in the chart's shape, click counting, the wheel's units,
// and the listener on a host (a stand-in element over Node's EventTarget, since the tests run
// without a DOM).
import { describe, expect, it } from 'vitest';
import type { ChartPointerEvent } from '../api/index.ts';
import {
  ClickCounter,
  chartPointerEvent,
  isApplePlatform,
  listenForInput,
  type PointerLike,
  pointerKind,
} from './dom.ts';
import type { Interaction } from './gestures.ts';
import {
  type ChartWheelEvent,
  DELTA_MODES,
  PIXELS_PER_LINE,
  pinchFactor,
  scaleFactor,
  WHEEL_FACTOR_LIMITS,
  wheelFactor,
  wheelPixels,
} from './wheel.ts';

const POINTER: PointerLike = {
  clientX: 130,
  clientY: 90,
  pointerId: 3,
  pointerType: 'mouse',
  isPrimary: true,
  button: 0,
  buttons: 1,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
};

const AT = { left: 30, top: 40, clickCount: 2, time: 77, apple: false } as const;

it('a_pointer_event_is_measured_from_the_host_and_named_as_the_chart_names_it', () => {
  const down = chartPointerEvent(POINTER, 'down', AT);
  expect(down).toMatchObject({
    phase: 'down',
    x: 100,
    y: 50,
    pointerType: 'mouse',
    coarse: false,
    button: 'primary',
    pressed: true,
    clickCount: 2,
    time: 77,
  });
  const move = chartPointerEvent({ ...POINTER, button: -1 }, 'move', AT);
  expect([move.button, move.clickCount], 'a move changes no button').toEqual([null, 0]);
  const finger = chartPointerEvent({ ...POINTER, pointerType: 'touch' }, 'down', AT);
  expect([finger.pointerType, finger.coarse]).toEqual(['touch', true]);
  const barrel = chartPointerEvent(
    { ...POINTER, pointerType: 'pen', button: 2, buttons: 3 },
    'down',
    AT,
  );
  expect(barrel.button, "a pen's barrel button").toBe('secondary');
  expect(chartPointerEvent({ ...POINTER, button: 1 }, 'down', AT).button).toBe('middle');
  expect(chartPointerEvent({ ...POINTER, buttons: 0 }, 'up', AT).pressed).toBe(false);
  expect(pointerKind('something new')).toBe('mouse');
});

it('the_command_key_is_cmd_on_apple_platforms_and_ctrl_elsewhere', () => {
  const both = { ...POINTER, ctrlKey: false, metaKey: true };
  expect(chartPointerEvent(both, 'move', { ...AT, apple: true }).modKey).toBe(true);
  expect(chartPointerEvent(both, 'move', AT).modKey).toBe(false);
  expect(chartPointerEvent({ ...POINTER, ctrlKey: true }, 'move', AT).modKey).toBe(true);
  expect(isApplePlatform('MacIntel') && isApplePlatform('iPhone')).toBe(true);
  expect(isApplePlatform('Win32') || isApplePlatform('Linux x86_64')).toBe(false);
});

it('ctrl_click_is_a_right_click_on_an_apple_mouse_only', () => {
  const ctrl = { ...POINTER, ctrlKey: true };
  expect(chartPointerEvent(ctrl, 'down', { ...AT, apple: true }).button).toBe('secondary');
  expect(chartPointerEvent(ctrl, 'down', AT).button).toBe('primary');
  expect(
    chartPointerEvent({ ...ctrl, pointerType: 'touch' }, 'down', { ...AT, apple: true }).button,
    'a finger has no right-click',
  ).toBe('primary');
});

it('presses_count_as_repeats_within_half_a_second_and_six_pixels', () => {
  const clicks = new ClickCounter();
  expect(clicks.press('mouse', 10, 10, 0)).toBe(1);
  expect(clicks.press('mouse', 14, 13, 400), 'a double click').toBe(2);
  expect(clicks.press('mouse', 14, 13, 800), 'and a triple').toBe(3);
  expect(clicks.press('mouse', 14, 13, 1400), 'too late').toBe(1);
  expect(clicks.press('mouse', 30, 13, 1500), 'too far').toBe(1);
  expect(clicks.press('touch', 30, 13, 1600), 'another kind of pointer').toBe(1);
});

it('wheel_deltas_in_lines_and_pages_become_pixels', () => {
  expect(wheelPixels(3, DELTA_MODES.line, 400), "Firefox's notch is Chrome's").toBeCloseTo(100, 9);
  expect(wheelPixels(1, DELTA_MODES.page, 400)).toBe(400);
  expect(wheelPixels(-7, DELTA_MODES.pixel, 400)).toBe(-7);
  expect(wheelPixels(Number.NaN, DELTA_MODES.pixel, 400)).toBe(0);
  expect(PIXELS_PER_LINE * 3).toBeCloseTo(100, 9);
});

it('a_notch_zooms_as_degenviews_does_and_no_event_zooms_past_half_or_double', () => {
  expect(wheelFactor(-100), 'a notch up shows 16 % fewer bars').toBeCloseTo(0.84, 9);
  expect(wheelFactor(100)).toBeCloseTo(1.16, 9);
  expect(wheelFactor(-10_000)).toBe(WHEEL_FACTOR_LIMITS.min);
  expect(pinchFactor(10_000)).toBe(WHEEL_FACTOR_LIMITS.max);
  expect(pinchFactor(-100 * Math.log(1.25)), 'the bars follow the fingers').toBeCloseTo(0.8, 9);
  expect(scaleFactor(1, 1.25)).toBeCloseTo(0.8, 9);
  expect(scaleFactor(0, 1), 'a scale that is no scale').toBe(1);
});

// MARK: The listener

class StandInStyle {
  touchAction = '';
  userSelect = 'text';
  cursor = 'auto';
  readonly #properties = new Map<string, string>();
  getPropertyValue(name: string): string {
    return this.#properties.get(name) ?? '';
  }
  setProperty(name: string, value: string): void {
    this.#properties.set(name, value);
  }
}

class StandInHost extends EventTarget {
  readonly style = new StandInStyle();
  title = 'host';
  readonly captured = new Set<number>();
  readonly window = Object.assign(new EventTarget(), { navigator: { platform: 'Win32' } });
  readonly ownerDocument = { defaultView: this.window };
  getBoundingClientRect() {
    return { left: 30, top: 40, width: 760, height: 520 };
  }
  setPointerCapture(id: number): void {
    this.captured.add(id);
  }
}

/** An interaction that records what it is handed. */
function recorder() {
  const pointers: ChartPointerEvent[] = [];
  const wheels: ChartWheelEvent[] = [];
  const pinches: number[][] = [];
  let blurs = 0;
  let held = false;
  const interaction = {
    pointer: (event: ChartPointerEvent) => pointers.push(event),
    wheel: (event: ChartWheelEvent) => wheels.push(event),
    trackpadPinch: (x: number, y: number, before: number, after: number) =>
      pinches.push([x, y, before, after]),
    blur: () => {
      blurs += 1;
    },
    cursor: () => 'grabbing',
    tooltip: () => 'Zoom in',
    holding: () => held,
  } as unknown as Interaction;
  const hold = (next: boolean): void => {
    held = next;
  };
  return { interaction, pointers, wheels, pinches, blurs: () => blurs, hold };
}

function pointer(type: string, fields: Partial<PointerLike> = {}): Event {
  return Object.assign(new Event(type, { cancelable: true }), { ...POINTER, ...fields });
}

describe('listenForInput', () => {
  function listening(look = false) {
    const host = new StandInHost();
    const record = recorder();
    let now = 1000;
    const stop = listenForInput(host as unknown as HTMLElement, record.interaction, {
      now: () => now,
      ...(look ? { look } : {}),
    });
    return { host, ...record, stop, tick: (ms: number) => (now += ms) };
  }

  it('keeps_the_browsers_own_gestures_off_the_chart', () => {
    const { host } = listening();
    expect(host.style.touchAction).toBe('none');
    expect(host.style.userSelect).toBe('none');
    expect(host.style.getPropertyValue('-webkit-touch-callout')).toBe('none');
    const wheel = Object.assign(new Event('wheel', { cancelable: true }), {
      clientX: 100,
      clientY: 100,
      deltaX: 0,
      deltaY: 3,
      deltaMode: DELTA_MODES.line,
      ctrlKey: false,
      metaKey: false,
    });
    host.dispatchEvent(wheel);
    expect(wheel.defaultPrevented, 'no page scroll').toBe(true);
    const menu = new Event('contextmenu', { cancelable: true });
    host.dispatchEvent(menu);
    expect(menu.defaultPrevented, 'the chart has its own menu').toBe(true);
    const gesture = Object.assign(new Event('gesturestart', { cancelable: true }), { scale: 1 });
    host.dispatchEvent(gesture);
    expect(gesture.defaultPrevented, 'no page zoom').toBe(true);
  });

  it('hands_the_wheel_over_in_pixels_from_the_hosts_corner', () => {
    const { host, wheels } = listening();
    host.dispatchEvent(
      Object.assign(new Event('wheel', { cancelable: true }), {
        clientX: 130,
        clientY: 90,
        deltaX: 0,
        deltaY: 3,
        deltaMode: DELTA_MODES.line,
        ctrlKey: true,
        metaKey: false,
      }),
    );
    expect(wheels).toHaveLength(1);
    expect(wheels[0]?.x).toBe(100);
    expect(wheels[0]?.deltaY).toBeCloseTo(100, 9);
    expect(wheels[0]?.zoom, 'Ctrl, or a pinch').toBe(true);
  });

  it('captures_a_press_and_counts_a_double_click_into_its_release', () => {
    const { host, pointers, tick } = listening();
    for (let click = 0; click < 2; click += 1) {
      host.dispatchEvent(pointer('pointerdown'));
      tick(100);
      host.dispatchEvent(pointer('pointerup', { buttons: 0 }));
      tick(100);
    }
    expect(host.captured.has(3), 'its moves and release reach the chart wherever they go').toBe(
      true,
    );
    expect(pointers.map((event) => [event.phase, event.clickCount])).toEqual([
      ['down', 1],
      ['up', 1],
      ['down', 2],
      ['up', 2],
    ]);
    expect(pointers[0]?.time).toBe(1000);
  });

  it('a_second_button_while_one_is_held_is_a_press_of_its_own', () => {
    const { host, pointers } = listening();
    host.dispatchEvent(pointer('pointerdown'));
    host.dispatchEvent(pointer('pointermove', { button: 2, buttons: 3 }));
    host.dispatchEvent(pointer('pointermove', { button: 2, buttons: 1 }));
    host.dispatchEvent(pointer('pointermove', { button: -1, buttons: 1, clientX: 140 }));
    expect(pointers.map((event) => [event.phase, event.button])).toEqual([
      ['down', 'primary'],
      ['down', 'secondary'],
      ['up', 'secondary'],
      ['move', null],
    ]);
  });

  it('a_lost_capture_or_a_lost_window_ends_the_press', () => {
    const { host, pointers, blurs } = listening();
    host.dispatchEvent(pointer('pointerdown'));
    host.dispatchEvent(pointer('lostpointercapture'));
    expect(pointers.at(-1)?.phase).toBe('cancel');
    // After a release, a lost capture is the browser letting go: nothing more is said.
    host.dispatchEvent(pointer('pointerdown'));
    host.dispatchEvent(pointer('pointerup', { buttons: 0 }));
    host.dispatchEvent(pointer('lostpointercapture'));
    expect(pointers.map((event) => event.phase)).toEqual(['down', 'cancel', 'down', 'up']);
    host.window.dispatchEvent(new Event('blur'));
    expect(blurs()).toBe(1);
  });

  it('a_hovering_mouse_leaving_is_told_and_a_lifted_finger_is_not', () => {
    const { host, pointers } = listening();
    host.dispatchEvent(pointer('pointerleave', { button: -1, buttons: 0 }));
    host.dispatchEvent(pointer('pointerleave', { pointerType: 'touch', button: -1, buttons: 0 }));
    expect(pointers.map((event) => [event.phase, event.pointerType])).toEqual([['leave', 'mouse']]);
  });

  it('shows_the_cursor_and_the_tooltip_the_chart_asks_for', () => {
    const { host } = listening();
    host.dispatchEvent(pointer('pointermove', { button: -1, buttons: 0 }));
    expect(host.style.cursor).toBe('grabbing');
    expect(host.title).toBe('Zoom in');
  });

  it('a_safari_pinch_is_handed_over_step_by_step', () => {
    const { host, pinches } = listening();
    host.dispatchEvent(
      Object.assign(new Event('gesturestart', { cancelable: true }), { scale: 1 }),
    );
    for (const scale of [1.1, 1.3]) {
      host.dispatchEvent(
        Object.assign(new Event('gesturechange', { cancelable: true }), {
          scale,
          clientX: 230,
          clientY: 140,
        }),
      );
    }
    expect(pinches).toEqual([
      [200, 100, 1, 1.1],
      [200, 100, 1.1, 1.3],
    ]);
  });

  it('stopping_gives_the_host_back_and_hears_nothing_more', () => {
    const { host, pointers, stop } = listening();
    stop();
    expect([host.style.touchAction, host.style.userSelect, host.style.cursor, host.title]).toEqual([
      '',
      'text',
      'auto',
      'host',
    ]);
    host.dispatchEvent(pointer('pointerdown'));
    expect(pointers).toEqual([]);
  });

  it('leaves a chart only looked at the page’s scroll, wheel and pinch, but for a held finger', () => {
    const { host, pointers, wheels, pinches, hold } = listening(true);
    expect(host.style.touchAction, 'the page scrolls under a finger').toBe('pan-y');
    expect(host.style.userSelect).toBe('none');
    const wheel = Object.assign(new Event('wheel', { cancelable: true }), {
      clientX: 100,
      clientY: 100,
      deltaX: 0,
      deltaY: 3,
      deltaMode: DELTA_MODES.line,
      ctrlKey: false,
      metaKey: false,
    });
    host.dispatchEvent(wheel);
    expect(wheel.defaultPrevented, 'the page scrolls under the wheel').toBe(false);
    expect(wheels).toEqual([]);
    const gesture = Object.assign(new Event('gesturestart', { cancelable: true }), { scale: 1 });
    host.dispatchEvent(gesture);
    expect(gesture.defaultPrevented, 'the page zooms').toBe(false);
    host.dispatchEvent(
      Object.assign(new Event('gesturechange'), { scale: 2, clientX: 0, clientY: 0 }),
    );
    expect(pinches).toEqual([]);
    host.dispatchEvent(pointer('pointermove', { pointerType: 'mouse' }));
    expect(pointers.map((event) => event.phase)).toEqual(['move']);
    // A finger that moves is the page's; one held still for the values keeps its moves.
    const free = new Event('touchmove', { cancelable: true });
    host.dispatchEvent(free);
    expect(free.defaultPrevented).toBe(false);
    hold(true);
    const kept = new Event('touchmove', { cancelable: true });
    host.dispatchEvent(kept);
    expect(kept.defaultPrevented).toBe(true);
  });

  it('needs no touch move of its own on a chart that takes input: its touch action is none', () => {
    const { host, hold } = listening();
    hold(true);
    const move = new Event('touchmove', { cancelable: true });
    host.dispatchEvent(move);
    // No listener needed: the browser never scrolls it.
    expect(move.defaultPrevented).toBe(false);
    expect(host.style.touchAction).toBe('none');
  });
});
