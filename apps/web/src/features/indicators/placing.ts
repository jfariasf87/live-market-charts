// What asks a chart to place a script's confirm inputs (`pine-settings/confirm.ts`), and where a
// click on the chart lands. A request names the instance, why it is asked (the script was just
// added, so cancelling takes it off again; or its settings were applied or a pick was asked from
// them, so cancelling keeps what it had) and, for a pick, the one input. The chart holding that
// instance answers it; a newer request for the same instance replaces the older one.
import { BAR_OFFSET, barCount, type FrameState } from '@md/chart/api';
import { BAR_STRIDE } from '@md/protocol/base';
import type { PineInstanceId } from '@md/protocol/layout';
import { create } from 'zustand';
import type { ChartPoint } from '../pine-settings/confirm.ts';

/** Why the chart asks: cancelling a just-added script takes it off the chart. */
export type PlacingOrigin = 'add' | 'settings';

export interface PlacingRequest {
  readonly instanceId: PineInstanceId;
  readonly origin: PlacingOrigin;
  /** One input to pick on the chart, from the settings; `null` asks for every confirm input due. */
  readonly only: string | null;
}

export interface PlacingState {
  readonly requests: readonly PlacingRequest[];
  /** Asks the chart holding `instanceId` to place its inputs. */
  request(request: PlacingRequest): void;
  /** The request for `instanceId` is answered, or its instance is gone. */
  finish(instanceId: PineInstanceId): void;
}

export const usePlacingStore = create<PlacingState>((set) => ({
  requests: [],
  request(request) {
    set(({ requests }) => ({
      requests: [...requests.filter((each) => each.instanceId !== request.instanceId), request],
    }));
  },
  finish(instanceId) {
    set(({ requests }) => ({
      requests: requests.filter((each) => each.instanceId !== instanceId),
    }));
  },
}));

/** A pointer press or release: where, in client pixels, and when, in milliseconds. */
export interface PointerMark {
  readonly x: number;
  readonly y: number;
  readonly at: number;
}

/** How far a tap may slide, in CSS pixels, before it is a pan instead. */
export const TAP_SLOP = 10;
/** How long a tap may last before it is a press and hold. */
export const TAP_MS = 600;

/** Whether a press and its release are a tap (a click), not a pan or a long press. */
export function isTap(down: PointerMark, up: PointerMark): boolean {
  return Math.hypot(up.x - down.x, up.y - down.y) <= TAP_SLOP && up.at - down.at <= TAP_MS;
}

/**
 * The point under `x`, `y` (CSS pixels from the chart's top left): the open time of the bar whose
 * slot it is over, the nearest held bar's past either end; and the price over the price chart,
 * `null` over a script pane. `null` outside the plot and its panes, or with no bars.
 */
export function pointAt(frame: FrameState, x: number, y: number): ChartPoint | null {
  const count = barCount(frame.bars);
  const { plot } = frame;
  if (count === 0 || x < plot.x || x > plot.x + plot.width) return null;
  const bottom = Math.max(
    plot.y + plot.height,
    ...frame.panes.map((pane) => pane.rect.y + pane.rect.height),
  );
  if (y < plot.y || y > bottom) return null;
  const index = Math.min(count - 1, Math.max(0, Math.round(frame.projection.indexAt(x))));
  const time = frame.bars[index * BAR_STRIDE + BAR_OFFSET.openTime];
  if (time === undefined) return null;
  const overPrice = y <= plot.y + plot.height;
  const price = overPrice ? frame.projection.priceAt(y) : Number.NaN;
  return { time, price: Number.isFinite(price) ? price : null };
}
