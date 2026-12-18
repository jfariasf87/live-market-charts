// Ported from DegenView src/ui/chart/buttons.rs (`navigation`, `pane`, `paint_group`,
// `paint_button`), src/ui/chart/card/frame.rs (`paint_pane_title`) and src/ui/chart/card/zoom_rect.rs
// (`paint_zoom`) (GPL-3.0-only).
// What the interaction paints on the overlay canvas: Zoom In's rectangle, the navigation group at
// the foot of the plot, and each script pane's buttons with its title on hover. The groups fade
// in and out, and register their buttons with the chart's hit registry as they paint, so a press
// finds exactly what the user sees.
import { buttonsWanted } from '@md/core/chart/canvas';
import type { zoom } from '@md/core/chart/viewport';
import type { ButtonVisibility, PineInstanceId } from '@md/protocol/layout';
import {
  CHART_TEXT_EN,
  type Ctx2D,
  type FrameState,
  LAYERS,
  type Layer,
  type PaneFrame,
  type Rect,
} from '../api/index.ts';
import type { HitRegistry, HitTarget } from '../hit/index.ts';
import { PANE_TITLE_CHARS, truncated } from '../layout/index.ts';
import { PANE_TITLE_INSET, PANE_TITLE_SIZE } from '../render/index.ts';
import { withOpacity } from '../theme/index.ts';
import {
  type ButtonIcon,
  Fade,
  NAV_ACTIONS,
  type NavAction,
  navIcon,
  navigationFits,
  navigationRects,
  type PaneButton,
  paintIcon,
  paneButtons,
  paneButtonsFit,
  paneRects,
} from './buttons.ts';

/** The hit registry's owner of the navigation buttons. */
export const NAVIGATION_OWNER = 'navigation';
/** The hit registry's owner of the panes' buttons. */
export const PANE_BUTTONS_OWNER = 'pane-buttons';

/** The interaction's layers, in the navigation slot (K-03's): the rectangle, then the buttons. */
export const INTERACTION_LAYERS = {
  zoomIn: { canvas: LAYERS.navigation.canvas, order: LAYERS.navigation.order },
  navigation: { canvas: LAYERS.navigation.canvas, order: LAYERS.navigation.order + 1 },
  paneButtons: { canvas: LAYERS.navigation.canvas, order: LAYERS.navigation.order + 2 },
} as const;

/** What a button does when it is clicked, and whose fade decides whether it can be. */
export type ButtonTarget =
  | {
      readonly kind: 'navigation';
      readonly action: NavAction;
      readonly label: string;
      readonly enabled: boolean;
      readonly fade: string;
    }
  | {
      readonly kind: 'pane';
      readonly instanceId: PineInstanceId;
      readonly action: PaneButton;
      readonly label: string;
      readonly enabled: boolean;
      /** The pane fills the chart now: maximize gives the price chart back. */
      readonly maximized: boolean;
      readonly fade: string;
    };

/** What the layers read of the interaction's state. */
export interface InteractionView {
  /** Zoom In's rectangle being dragged, cut to the plot; `null` while none is. */
  zoomSelection(frame: FrameState): zoom.Selection | null;
  /** Something is over the chart: a mouse, a pen, a finger, or one that just lifted. */
  chartHovered(now: number): boolean;
  /** A pointer, or a finger that just lifted, is over `rect`. */
  hoveredOver(rect: Rect, now: number): boolean;
  /** The id (`owner:target`) of the button under the pointer or held down, if it can be pressed. */
  litButton(): string | null;
}

/** The ink of a hovered button's wash (`theme::ink(40)`). */
const LIT_ALPHA = 40 / 255;
/** The pill's fill over the plot (`0.92` of the surface). */
const PILL_ALPHA = 0.92;
const PILL_RADIUS = 8;
const BUTTON_RADIUS = 6;
/** Zoom In's wash and outline, in the neutral ink the chrome uses (`kit::primary`). */
const ZOOM_FILL_ALPHA = 0.1;
const ZOOM_STROKE_ALPHA = 0.55;
/** A group this faint is not drawn, and takes no press. */
const HIDDEN = 0.01;

function paintGroup(ctx: Ctx2D, frame: FrameState, pill: Rect, opacity: number): void {
  const { palette } = frame.theme;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.beginPath();
  ctx.roundRect(pill.x, pill.y, pill.width, pill.height, PILL_RADIUS);
  ctx.fillStyle = withOpacity(palette.surface, PILL_ALPHA);
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(pill.x + 0.5, pill.y + 0.5, pill.width - 1, pill.height - 1, PILL_RADIUS - 0.5);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.stroke();
  ctx.restore();
}

function paintButton(
  ctx: Ctx2D,
  frame: FrameState,
  rect: Rect,
  icon: ButtonIcon,
  lit: boolean,
  enabled: boolean,
  opacity: number,
): void {
  const { palette } = frame.theme;
  ctx.save();
  ctx.globalAlpha = opacity;
  if (lit && enabled) {
    ctx.beginPath();
    ctx.roundRect(rect.x, rect.y, rect.width, rect.height, BUTTON_RADIUS);
    ctx.fillStyle = withOpacity(palette.text, LIT_ALPHA);
    ctx.fill();
  }
  const color = enabled ? palette.text : withOpacity(palette.textSecondary, 0.5);
  paintIcon(ctx, [rect.x + rect.width / 2, rect.y + rect.height / 2], icon, color);
  ctx.restore();
}

/** A pane's title, where `paint_pane_title` sets it. */
function paintPaneTitle(ctx: Ctx2D, frame: FrameState, pane: PaneFrame): void {
  const { theme } = frame;
  ctx.save();
  ctx.font = `${PANE_TITLE_SIZE}px ${theme.palette.fontFamily}`;
  ctx.fillStyle = theme.scaleText;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(
    truncated(pane.name, PANE_TITLE_CHARS),
    pane.rect.x + PANE_TITLE_INSET.x,
    pane.rect.y + PANE_TITLE_INSET.y,
  );
  ctx.restore();
}

/**
 * The interaction's layers and the state they keep: each group's fade, and the buttons they drew,
 * in the chart's hit registry.
 */
export class ButtonLayers {
  readonly layers: readonly Layer[];
  readonly #view: InteractionView;
  readonly #hits: HitRegistry;
  readonly #fades = new Map<string, Fade>();

  constructor(view: InteractionView, hits: HitRegistry) {
    this.#view = view;
    this.#hits = hits;
    this.layers = [this.#zoomLayer(), this.#navigationLayer(), this.#paneLayer()];
  }

  /** The button drawn at `(x, y)`, if one is there: its id (`owner:target`) and what it does. */
  at(x: number, y: number): { readonly id: string; readonly target: ButtonTarget } | null {
    const hit = this.#hits.at(x, y);
    if (hit === null || (hit.owner !== NAVIGATION_OWNER && hit.owner !== PANE_BUTTONS_OWNER)) {
      return null;
    }
    return { id: `${hit.owner}:${hit.target.id}`, target: hit.target.value as ButtonTarget };
  }

  /** How visible `target`'s group is at `now`. */
  opacity(target: ButtonTarget, now: number): number {
    return this.#fades.get(target.fade)?.value(now) ?? 0;
  }

  /** Forgets the buttons drawn: the layers are going. */
  clear(): void {
    this.#hits.clear(NAVIGATION_OWNER);
    this.#hits.clear(PANE_BUTTONS_OWNER);
    this.#fades.clear();
  }

  /** The group's fade, heading for `wanted` from `now`; a new group starts where it is wanted. */
  #fade(key: string, wanted: boolean, now: number): Fade {
    let fade = this.#fades.get(key);
    if (fade === undefined) {
      fade = new Fade(wanted, now);
      this.#fades.set(key, fade);
    }
    fade.set(wanted, now);
    return fade;
  }

  #unsettled(prefix: string, now: number): boolean {
    for (const [key, fade] of this.#fades) {
      if (key.startsWith(prefix) && !fade.settled(now)) return true;
    }
    return false;
  }

  /** The rectangle Zoom In drags, over the drawings and clipped to the plot (`paint_zoom`). */
  #zoomLayer(): Layer {
    const view = this.#view;
    return {
      id: 'zoom-in',
      ...INTERACTION_LAYERS.zoomIn,
      reads: ['pointer', 'tool', 'layout', 'view'],
      paint(ctx, frame) {
        const selection = view.zoomSelection(frame);
        if (selection === null) return;
        const { plot, theme } = frame;
        const width = selection.right - selection.left;
        const height = selection.bottom - selection.top;
        ctx.save();
        ctx.beginPath();
        ctx.rect(plot.x, plot.y, plot.width, plot.height);
        ctx.clip();
        ctx.fillStyle = withOpacity(theme.palette.text, ZOOM_FILL_ALPHA);
        ctx.fillRect(selection.left, selection.top, width, height);
        ctx.strokeStyle = withOpacity(theme.palette.text, ZOOM_STROKE_ALPHA);
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        ctx.strokeRect(
          selection.left + 0.5,
          selection.top + 0.5,
          Math.max(width - 1, 0),
          Math.max(height - 1, 0),
        );
        ctx.restore();
      },
    };
  }

  /** Zoom, scroll and reset at the foot of the plot (`buttons::navigation`). */
  #navigationLayer(): Layer {
    return {
      id: 'navigation',
      ...INTERACTION_LAYERS.navigation,
      reads: ['pointer', 'layout', 'theme', 'view'],
      paint: (ctx, frame) => {
        const hits = this.#hits;
        if (frame.scale === null || !navigationFits(frame.plot)) {
          hits.clear(NAVIGATION_OWNER);
          return;
        }
        const now = frame.now;
        const wanted = buttonsWanted(frame.theme.buttons.navigation, this.#view.chartHovered(now));
        const opacity = this.#fade(NAVIGATION_OWNER, wanted, now).value(now);
        if (opacity <= HIDDEN) {
          hits.clear(NAVIGATION_OWNER);
          return;
        }
        const { pill, buttons } = navigationRects(frame.plot);
        paintGroup(ctx, frame, pill, opacity);
        const lit = this.#view.litButton();
        const targets: HitTarget<ButtonTarget>[] = [];
        NAV_ACTIONS.forEach((action, index) => {
          const rect = buttons[index];
          if (rect === undefined) return;
          paintButton(
            ctx,
            frame,
            rect,
            navIcon(action),
            lit === `${NAVIGATION_OWNER}:${action}`,
            true,
            opacity,
          );
          targets.push({
            id: action,
            rect,
            value: {
              kind: 'navigation',
              action,
              label: (frame.text ?? CHART_TEXT_EN).nav[action],
              enabled: true,
              fade: NAVIGATION_OWNER,
            },
          });
        });
        hits.set(NAVIGATION_OWNER, INTERACTION_LAYERS.navigation.order, targets);
      },
      animating: (frame) => this.#unsettled(NAVIGATION_OWNER, frame.now),
    };
  }

  /**
   * Each script pane's buttons along its top-right, and its title while they show on hover (the
   * engine draws it when they always show, and on a collapsed or maximized pane, whose buttons
   * always show: they are the only way back).
   */
  #paneLayer(): Layer {
    return {
      id: 'pane-buttons',
      ...INTERACTION_LAYERS.paneButtons,
      reads: ['pointer', 'layout', 'theme', 'view', 'pine'],
      paint: (ctx, frame) => {
        const now = frame.now;
        const right = frame.plot.x + frame.plot.width;
        const lit = this.#view.litButton();
        const targets: HitTarget<ButtonTarget>[] = [];
        const shown = new Set<string>();
        frame.panes.forEach((pane, index) => {
          if (!paneButtonsFit(pane.rect, right)) return;
          const key = `pane:${pane.instanceId}`;
          shown.add(key);
          const hovered = this.#view.hoveredOver(pane.rect, now);
          const pinned = pane.collapsed || pane.maximized;
          const visibility: ButtonVisibility = pinned ? 'always' : frame.theme.buttons.pane;
          if (!pinned && visibility === 'on_hover' && hovered) paintPaneTitle(ctx, frame, pane);
          const opacity = this.#fade(key, buttonsWanted(visibility, hovered), now).value(now);
          if (opacity <= HIDDEN) return;
          const { pill, buttons } = paneRects(pane.rect, right);
          paintGroup(ctx, frame, pill, opacity);
          const specs = paneButtons(
            {
              canMoveUp: index > 0,
              canMoveDown: index + 1 < frame.panes.length,
              collapsed: pane.collapsed,
              maximized: pane.maximized,
            },
            (frame.text ?? CHART_TEXT_EN).pane,
          );
          specs.forEach((spec, at) => {
            const rect = buttons[at];
            if (rect === undefined) return;
            const id = `${pane.instanceId}:${spec.action}`;
            const isLit = lit === `${PANE_BUTTONS_OWNER}:${id}`;
            paintButton(ctx, frame, rect, spec.icon, isLit, spec.enabled, opacity);
            targets.push({
              id,
              rect,
              value: {
                kind: 'pane',
                instanceId: pane.instanceId,
                action: spec.action,
                label: spec.label,
                enabled: spec.enabled,
                maximized: pane.maximized,
                fade: key,
              },
            });
          });
        });
        for (const key of [...this.#fades.keys()]) {
          if (key.startsWith('pane:') && !shown.has(key)) this.#fades.delete(key);
        }
        this.#hits.set(PANE_BUTTONS_OWNER, INTERACTION_LAYERS.paneButtons.order, targets);
      },
      animating: (frame) => this.#unsettled('pane:', frame.now),
    };
  }
}
