// Ported from DegenView src/ui/chart/buttons.rs (GPL-3.0-only).
// The buttons a chart carries on its own canvas: the navigation group (zoom, scroll, reset) at the
// foot of the plot, and the pane group (move, collapse, maximize, remove) on each script pane. This
// file is their geometry, their fade and their icons; the layers that paint them and the presses
// that click them are the interaction's (`./gestures.ts`). Hiding a group hides only the buttons:
// the wheel, the trackpad and the drag drive the same viewport.
import {
  CHART_TEXT_EN,
  type ChartText,
  type CssColor,
  type Ctx2D,
  type Rect,
} from '../api/index.ts';

/** A button's side, in CSS pixels. */
export const BUTTON = 20;
/** The gap between two buttons of a group. */
export const GAP = 2;
/** The pill's padding around its buttons. */
export const PADDING = 2;
/** How far the navigation group sits inside the plot's bottom-left corner. */
export const INSET = 10;
/** How long a group takes to fade in or out (`FADE`, 0.12 s). */
export const FADE_MS = 120;
/** A fading group takes clicks once it is this opaque (`CLICKABLE`). */
export const CLICKABLE = 0.5;
/**
 * A finger does not hover: a touch keeps the on-hover buttons up this long after it lifts, so a
 * phone reaches them with a first tap and presses them with a second. Ours: DegenView is a desktop
 * app and has no rule for it.
 */
export const TOUCH_HOVER_MS = 3000;

/** The navigation buttons, left to right (`NavAction::ALL`). */
export const NAV_ACTIONS = ['zoom_in', 'zoom_out', 'scroll_left', 'scroll_right', 'reset'] as const;
export type NavAction = (typeof NAV_ACTIONS)[number];

/** What each navigation button says on hover (`NavAction::label`). */
export const NAV_LABELS: Readonly<Record<NavAction, string>> = {
  zoom_in: 'Zoom in',
  zoom_out: 'Zoom out',
  scroll_left: 'Scroll to the left',
  scroll_right: 'Scroll to the right',
  reset: 'Reset chart view',
};

/** The icons the buttons draw. */
export const BUTTON_ICONS = [
  'plus',
  'minus',
  'chevron_left',
  'chevron_right',
  'chevron_up',
  'chevron_down',
  'undo',
  'maximize',
  'restore',
  'xmark',
] as const;
export type ButtonIcon = (typeof BUTTON_ICONS)[number];

const NAV_ICONS: Readonly<Record<NavAction, ButtonIcon>> = {
  zoom_in: 'plus',
  zoom_out: 'minus',
  scroll_left: 'chevron_left',
  scroll_right: 'chevron_right',
  reset: 'undo',
};

/** The icon of a navigation button (`NavAction::icon`). */
export function navIcon(action: NavAction): ButtonIcon {
  return NAV_ICONS[action];
}

/** A script pane's buttons, left to right (`PaneAction`). */
export const PANE_BUTTONS = [
  'move_up',
  'move_down',
  'toggle_collapse',
  'toggle_maximize',
  'remove',
] as const;
export type PaneButton = (typeof PANE_BUTTONS)[number];

/** What a pane's buttons need to know about the pane (`PaneState`). */
export interface PaneButtonState {
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly collapsed: boolean;
  readonly maximized: boolean;
}

/** One button of a pane's group: what it does, how it looks, and whether it can be pressed. */
export interface PaneButtonSpec {
  readonly action: PaneButton;
  readonly icon: ButtonIcon;
  readonly label: string;
  readonly enabled: boolean;
}

/** A pane's five buttons (`PaneState::buttons`). */
export function paneButtons(
  state: PaneButtonState,
  labels: ChartText['pane'] = CHART_TEXT_EN.pane,
): readonly PaneButtonSpec[] {
  return [
    { action: 'move_up', icon: 'chevron_up', label: labels.moveUp, enabled: state.canMoveUp },
    {
      action: 'move_down',
      icon: 'chevron_down',
      label: labels.moveDown,
      enabled: state.canMoveDown,
    },
    {
      action: 'toggle_collapse',
      icon: state.collapsed ? 'plus' : 'minus',
      label: state.collapsed ? labels.expand : labels.collapse,
      // A maximized pane cannot also be collapsed.
      enabled: !state.maximized,
    },
    {
      action: 'toggle_maximize',
      icon: state.maximized ? 'restore' : 'maximize',
      label: state.maximized ? labels.restore : labels.maximize,
      enabled: !state.collapsed,
    },
    { action: 'remove', icon: 'xmark', label: labels.remove, enabled: true },
  ];
}

// MARK: Geometry

/** A group of `count` buttons, padding included (`group_width`). */
export function groupWidth(count: number): number {
  return count * BUTTON + Math.max(count - 1, 0) * GAP + 2 * PADDING;
}

/** A group's pill and the rectangle of each of its buttons. */
export interface ButtonGroupRects {
  readonly pill: Rect;
  readonly buttons: readonly Rect[];
}

function groupAt(x: number, y: number, count: number): ButtonGroupRects {
  const pill = { x, y, width: groupWidth(count), height: BUTTON + 2 * PADDING };
  const buttons = Array.from({ length: count }, (_, index) => ({
    x: pill.x + PADDING + index * (BUTTON + GAP),
    y: pill.y + PADDING,
    width: BUTTON,
    height: BUTTON,
  }));
  return { pill, buttons };
}

/** Whether the plot has room for the navigation group (`navigation_fits`). */
export function navigationFits(plot: Rect): boolean {
  return (
    plot.width >= groupWidth(NAV_ACTIONS.length) + 2 * INSET &&
    plot.height >= 3 * BUTTON + 2 * INSET
  );
}

/** The navigation group, bottom-left inside `plot` (`navigation_rects`). */
export function navigationRects(plot: Rect): ButtonGroupRects {
  const height = BUTTON + 2 * PADDING;
  return groupAt(plot.x + INSET, plot.y + plot.height - INSET - height, NAV_ACTIONS.length);
}

/** Whether a pane is tall and wide enough for its buttons beside a title (`pane_fits`). */
export function paneButtonsFit(pane: Rect, right: number): boolean {
  return (
    pane.height >= BUTTON + 2 * PADDING && right - pane.x >= groupWidth(PANE_BUTTONS.length) + 80
  );
}

/** A pane's group, along its top-right, left of `right` (`pane_rects`). */
export function paneRects(pane: Rect, right: number): ButtonGroupRects {
  const width = groupWidth(PANE_BUTTONS.length);
  const height = BUTTON + 2 * PADDING;
  const top = pane.y + Math.min(4, Math.max(pane.height - height, 0) / 2);
  return groupAt(right - 6 - width, top, PANE_BUTTONS.length);
}

/** `rect` grown by `by` on every side (egui's `Rect::expand`). */
export function expanded(rect: Rect, by: number): Rect {
  return {
    x: rect.x - by,
    y: rect.y - by,
    width: rect.width + 2 * by,
    height: rect.height + 2 * by,
  };
}

// MARK: Fade

/**
 * How visible a group is: it moves towards the wanted state at a steady pace, so a group fades
 * rather than pops (egui's `animate_bool_with_time`). The first state it is given is taken at once.
 */
export class Fade {
  #value: number;
  #target: number;
  #at: number;

  constructor(shown: boolean, now: number) {
    this.#value = shown ? 1 : 0;
    this.#target = this.#value;
    this.#at = now;
  }

  /** The opacity at `now`, 0 to 1. */
  value(now: number): number {
    const step = Math.max(now - this.#at, 0) / FADE_MS;
    return this.#target > this.#value
      ? Math.min(this.#target, this.#value + step)
      : Math.max(this.#target, this.#value - step);
  }

  /** Heads for shown or hidden from `now`. */
  set(shown: boolean, now: number): void {
    const target = shown ? 1 : 0;
    if (target === this.#target) return;
    this.#value = this.value(now);
    this.#target = target;
    this.#at = now;
  }

  /** It has reached where it is heading. */
  settled(now: number): boolean {
    return this.value(now) === this.#target;
  }
}

// MARK: Icons

/** Each icon as polylines and arcs on a 24-unit grid (Lucide's), drawn into a 12 px box. */
type Stroke =
  | { readonly kind: 'line'; readonly points: readonly (readonly [number, number])[] }
  | {
      readonly kind: 'arc';
      readonly x: number;
      readonly y: number;
      readonly radius: number;
      readonly from: number;
      readonly to: number;
    };

const line = (...points: (readonly [number, number])[]): Stroke => ({ kind: 'line', points });

const ICON_STROKES: Readonly<Record<ButtonIcon, readonly Stroke[]>> = {
  plus: [line([5, 12], [19, 12]), line([12, 5], [12, 19])],
  minus: [line([5, 12], [19, 12])],
  chevron_left: [line([15, 18], [9, 12], [15, 6])],
  chevron_right: [line([9, 18], [15, 12], [9, 6])],
  chevron_up: [line([18, 15], [12, 9], [6, 15])],
  chevron_down: [line([6, 9], [12, 15], [18, 9])],
  undo: [
    line([9, 14], [4, 9], [9, 4]),
    line([4, 9], [14.5, 9]),
    { kind: 'arc', x: 14.5, y: 14.5, radius: 5.5, from: -Math.PI / 2, to: Math.PI / 2 },
    line([14.5, 20], [11, 20]),
  ],
  maximize: [
    line([8, 3], [3, 3], [3, 8]),
    line([16, 3], [21, 3], [21, 8]),
    line([3, 16], [3, 21], [8, 21]),
    line([21, 16], [21, 21], [16, 21]),
  ],
  restore: [
    line([8, 3], [8, 8], [3, 8]),
    line([16, 3], [16, 8], [21, 8]),
    line([3, 16], [8, 16], [8, 21]),
    line([21, 16], [16, 16], [16, 21]),
  ],
  xmark: [line([6, 6], [18, 18]), line([18, 6], [6, 18])],
};

/** The icon's side, in CSS pixels, centred in its button. */
export const ICON_SIZE = 12;
const ICON_GRID = 24;
const ICON_LINE_WIDTH = 1.25;

/** Draws `icon` into the `ICON_SIZE` box centred on `centre`, bare: no tile, disc or circle. */
export function paintIcon(
  ctx: Ctx2D,
  centre: readonly [number, number],
  icon: ButtonIcon,
  color: CssColor,
): void {
  const unit = ICON_SIZE / ICON_GRID;
  const left = centre[0] - ICON_SIZE / 2;
  const top = centre[1] - ICON_SIZE / 2;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = ICON_LINE_WIDTH;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const stroke of ICON_STROKES[icon]) {
    if (stroke.kind === 'arc') {
      const x = left + stroke.x * unit;
      const y = top + stroke.y * unit;
      ctx.moveTo(
        x + Math.cos(stroke.from) * stroke.radius * unit,
        y + Math.sin(stroke.from) * stroke.radius * unit,
      );
      ctx.arc(x, y, stroke.radius * unit, stroke.from, stroke.to);
      continue;
    }
    stroke.points.forEach(([x, y], index) => {
      const at: [number, number] = [left + x * unit, top + y * unit];
      if (index === 0) ctx.moveTo(...at);
      else ctx.lineTo(...at);
    });
  }
  ctx.stroke();
  ctx.restore();
}
