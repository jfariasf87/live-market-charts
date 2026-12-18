// What a chart draws besides its own bars: Pine outputs, read through a view the output store keeps
// up to date, and compared markets with their bars.
import type {
  CompareOverlay,
  OverlayId,
  PineInstanceConfig,
  PineInstanceId,
} from '@md/protocol/layout';
import type { Decoded, PineOutputSnapshot } from '@md/protocol/pine';

/**
 * A Pine snapshot as the bridge's output store holds it: every output's per-bar channels decoded
 * to typed arrays (`Decoded`: numbers to a `Float64Array` with NaN for `na`, booleans to a
 * `Uint8Array`), everything else as the JSON form has it.
 */
export type DecodedPineOutput = {
  readonly [K in keyof PineOutputSnapshot]: PineOutputSnapshot[K] extends readonly (infer Item)[]
    ? readonly Decoded<Item>[]
    : Decoded<PineOutputSnapshot[K]>;
} & {
  /**
   * Where the output's bars sit on the chart's: the open time of the bar its bar 0 ran on. A
   * strategy that skips the forming bar, a run that failed part way and an output kept while newer
   * bars arrive end before the chart's newest bar, and a phone's cap starts it after the oldest,
   * so the chart places the output by this time. Absent or `null` (or a time the chart's bars do
   * not hold), the output's last bar is taken to be the chart's newest.
   */
  readonly firstBarTime?: number | null;
};

/**
 * A read-only view of one instance's latest output. The store may update it in place as deltas
 * arrive; `revision` moves whenever its content does (the `rev` of the last delta applied), which
 * is how the chart knows to repaint. The chart reads it while painting and never writes to it.
 */
export type PineOutputView = DecodedPineOutput & { readonly revision: number };

/**
 * Where an instance's outputs go on the chart: its entry of the chart's `pineInstances`, plus its
 * place in that list. Script panes stack in `order`, from the price chart down.
 */
export type PinePlacement = Pick<
  PineInstanceConfig,
  'name' | 'visible' | 'visualOrder' | 'paneCollapsed'
> & {
  /** The instance's index in `ChartConfig.pineInstances`. */
  readonly order: number;
};

/**
 * One instance on the chart. A visible instance whose output is not an overlay has a script pane;
 * a hidden one draws nothing and has none (it still runs).
 */
export interface PineFrame {
  readonly instanceId: PineInstanceId;
  readonly placement: PinePlacement;
  readonly output: PineOutputView;
}

/**
 * A compared market and its bars (a bar block on the market's own timeframe). `bars` is `null`
 * until they arrive, or when they cannot be fetched: the overlay keeps its place and is not drawn.
 */
export interface OverlaySeries {
  readonly overlay: CompareOverlay;
  readonly bars: Float64Array | null;
}

/**
 * Why a compared market is or is not drawn right now (DegenView's `LineState`), checked in this
 * order:
 *
 * - `unsupported`: the chart draws a price-based type, which has no time axis to share;
 * - `blocked`: it is the chart's own market (compared by `marketKey`): kept, not drawn;
 * - `hidden`: the user hid it;
 * - `waiting`: no bars yet (`null`, or none held);
 * - `no_overlap`: bars, but none on the bars in view;
 * - `no_baseline`: on the chart's scale, which has no reference price to rebase onto;
 * - `drawn`.
 */
export const OVERLAY_LINE_STATES = [
  'drawn',
  'hidden',
  'waiting',
  'no_overlap',
  'no_baseline',
  'blocked',
  'unsupported',
] as const;
export type OverlayLineState = (typeof OVERLAY_LINE_STATES)[number];

/** One compared market as the chart has it now, for the app's rows of compared markets. */
export interface OverlayLegendEntry {
  readonly id: OverlayId;
  readonly state: OverlayLineState;
  /**
   * Its newest value among every bar held, read by its `source` (`overlay_last_price`): a real
   * price, `null` until it has one.
   */
  readonly lastPrice: number | null;
}
