// Ported from DegenView src/ui/chart/card/navigation.rs (`Regions::of`) (GPL-3.0-only).
// What lies under a point of a chart: the region the gestures read (plot, price axis, time axis, a
// script pane, elsewhere), and the targets layers register as they paint (a pane's buttons, the
// navigation buttons, a Pine label with a tooltip), topmost first.
import type { PineInstanceId } from '@md/protocol/layout';
import type { FrameState, PointerRegion, Rect } from '../api/index.ts';

/** Whether `rect` holds the point, its edges included (egui's `Rect::contains`). */
export function contains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

/** A region, and the script pane when it is one. */
export interface RegionHit {
  readonly region: PointerRegion;
  readonly pane?: PineInstanceId;
}

/**
 * The region of `frame` at `(x, y)` (`Regions::of`): the plot; else nothing off the chart; else a
 * pane below the price chart's time axis; else the price axis right of the plot and down to its
 * bottom; else the time axis under the plot; else the corner between the axes, which is neither.
 * A point below the time axis that no pane holds (the chart's very bottom edge) is elsewhere.
 */
export function regionAt(frame: FrameState, x: number, y: number): RegionHit {
  const { plot } = frame;
  const chart = { x: 0, y: 0, width: frame.size.cssWidth, height: frame.size.cssHeight };
  if (frame.scale !== null && contains(plot, x, y)) return { region: 'plot' };
  if (!contains(chart, x, y)) return { region: 'elsewhere' };
  const mainBottom = frame.timeAxis.y + frame.timeAxis.height;
  if (y >= mainBottom) {
    const pane = frame.panes.find(
      (candidate) => y >= candidate.rect.y && y < candidate.rect.y + candidate.rect.height,
    );
    return pane === undefined ? { region: 'elsewhere' } : { region: 'pane', pane: pane.instanceId };
  }
  const plotRight = plot.x + plot.width;
  const plotBottom = plot.y + plot.height;
  if (x > plotRight && y <= plotBottom) return { region: 'price_axis' };
  if (y > plotBottom && x <= plotRight) return { region: 'time_axis' };
  return { region: 'elsewhere' };
}

/** Something a layer drew that a pointer can land on. */
export interface HitTarget<Value = unknown> {
  /** Unique among its owner's targets. */
  readonly id: string;
  readonly rect: Rect;
  /** What the owner makes of a hit (an action, a tooltip). */
  readonly value: Value;
}

interface OwnerTargets {
  readonly z: number;
  readonly targets: readonly HitTarget[];
}

/**
 * The targets the chart's layers registered, by owner. A layer replaces its own set each time it
 * paints, so a canvas painted less often keeps its targets valid in between. The topmost target
 * wins: the owner with the highest `z` (its layer's paint order), and within one owner the target
 * added last.
 */
export class HitRegistry {
  readonly #owners = new Map<string, OwnerTargets>();

  /** Replaces `owner`'s targets, drawn at paint order `z`. */
  set(owner: string, z: number, targets: readonly HitTarget[]): void {
    if (targets.length === 0) {
      this.#owners.delete(owner);
      return;
    }
    this.#owners.set(owner, { z, targets: [...targets] });
  }

  /** Forgets `owner`'s targets: its layer was removed, or draws none. */
  clear(owner: string): void {
    this.#owners.delete(owner);
  }

  /** The topmost target at `(x, y)`, with its owner; `null` over nothing registered. */
  at(x: number, y: number): { readonly owner: string; readonly target: HitTarget } | null {
    let best: { owner: string; target: HitTarget; z: number } | null = null;
    for (const [owner, { z, targets }] of this.#owners) {
      if (best !== null && z < best.z) continue;
      for (let index = targets.length - 1; index >= 0; index -= 1) {
        const target = targets[index];
        if (target !== undefined && contains(target.rect, x, y)) {
          if (best === null || z >= best.z) best = { owner, target, z };
          break;
        }
      }
    }
    return best === null ? null : { owner: best.owner, target: best.target };
  }
}
