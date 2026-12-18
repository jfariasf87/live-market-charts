// Ported from DegenView src/model/forecast/position.rs (GPL-3.0-only).
// Pure risk, reward, quantity and bar-outcome arithmetic for Long/Short position drawings and
// position forecasts. Analytical only: never touches orders or paper-trading state.
import type { Candle } from '@md/protocol/base';
import { powi, roundHalfAway } from '../../chart/canvas/numbers.ts';
import type { ResolvedPositionOptions } from '../style/index.ts';

/** Which way a hypothetical position drawing is taken (`Side`). */
export const POSITION_SIDES = ['long', 'short'] as const;
export type PositionSide = (typeof POSITION_SIDES)[number];

/** `+1` for a long, `-1` for a short: the direction a profit lies in (`Side::sign`). */
export function positionSideSign(side: PositionSide): number {
  return side === 'long' ? 1 : -1;
}

/** The settings a position drawing is sized by (`Sizing`). */
export type PositionSizing = {
  readonly account: number;
  /** The smallest amount of the instrument traded: a quantity is in lots of this. */
  readonly lot: number;
  /** Risked per trade: a percentage of the account when `riskIsPercent`, else an amount. */
  readonly risk: number;
  readonly riskIsPercent: boolean;
  readonly leverage: number;
  /** What one unit of price movement is worth per lot (`1` when priced in the traded currency). */
  readonly pointValue: number;
  /** Decimal places the quantity is rounded to (0 to 8). */
  readonly qtyPrecision: number;
};

/** Adapts resolved drawing `PositionOptions` into `PositionSizing` with `pointValue = 1`. */
export function sizingFromPositionOptions(
  options: ResolvedPositionOptions,
  pointValue = 1,
): PositionSizing {
  return {
    account: options.account,
    lot: options.lot,
    risk: options.risk,
    riskIsPercent: options.riskPercent,
    leverage: options.leverage,
    pointValue,
    qtyPrecision: options.qtyPrecision,
  };
}

/** What a position drawing works out to (`Stats`). */
export type PositionStats = {
  /** Distance to target in the direction of profit, in price (negative on the losing side). */
  readonly targetDistance: number;
  /** Target distance as a percentage of the entry price. */
  readonly targetPercent: number | null;
  /** Distance to stop in the direction of loss, in price (negative on the winning side). */
  readonly stopDistance: number;
  readonly stopPercent: number | null;
  /** Reward over risk; `null` unless the stop is on the losing side of the entry. */
  readonly riskReward: number | null;
  /** The amount at risk. */
  readonly riskSize: number;
  /** Quantity in lots: smaller of what risk and leverage allow, rounded to `qtyPrecision`. */
  readonly quantity: number | null;
  /** Profit at the target and loss at the stop (negative), in the account's currency. */
  readonly profit: number | null;
  readonly loss: number | null;
  /** The account after the target and after the stop. */
  readonly balanceAtTarget: number | null;
  readonly balanceAtStop: number | null;
};

/** Where the price went after the entry (`Outcome`). */
export type PositionOutcome =
  | { readonly kind: 'open'; readonly last: number }
  | { readonly kind: 'target'; readonly bar: number }
  | { readonly kind: 'stop'; readonly bar: number };

/** How a position forecast turned out (`ForecastResult`). */
export const FORECAST_RESULTS = ['success', 'failure'] as const;
export type ForecastResult = (typeof FORECAST_RESULTS)[number];

/** The candle fields position and forecast outcome checks read. */
export type PositionBar = Pick<Candle, 'high' | 'low' | 'close'>;

function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

/** Rounds to `places` decimals (at most 8), matching Rust `f64::round` (half away from zero). */
function roundTo(value: number, places: number): number {
  const clamped = Math.min(Math.max(0, Math.trunc(places)), 8);
  const scale = powi(10, clamped);
  return roundHalfAway(value * scale) / scale;
}

/**
 * What a `side` position with these prices and `sizing` works out to (`stats`).
 *
 * - Reward over risk: `(target - entry) / (entry - stop)` for a long (negated for a short).
 * - Quantity: `min(riskQuantity, leverageQuantity)`, rounded to `sizing.qtyPrecision`.
 * - Profit/loss: `distance * quantity * pointValue * lot`.
 */
export function positionStats(
  side: PositionSide,
  entry: number,
  stop: number,
  target: number,
  sizing: PositionSizing,
): PositionStats {
  const sign = positionSideSign(side);
  const targetDistance = sign * (target - entry);
  const stopDistance = sign * (entry - stop);

  const percent = (distance: number): number | null =>
    entry !== 0 && Number.isFinite(entry) ? finiteOrNull((distance / Math.abs(entry)) * 100) : null;

  const riskSize = sizing.riskIsPercent ? (sizing.account * sizing.risk) / 100 : sizing.risk;
  const usable = (value: number): boolean => Number.isFinite(value) && value > 0;

  let byRisk: number | null = null;
  if (stopDistance > 0 && usable(sizing.pointValue) && usable(sizing.lot)) {
    const candidate = finiteOrNull(riskSize / (stopDistance * sizing.pointValue) / sizing.lot);
    if (candidate !== null && candidate >= 0) {
      byRisk = candidate;
    }
  }

  let byLeverage: number | null = null;
  if (
    usable(Math.abs(entry)) &&
    usable(sizing.leverage) &&
    usable(sizing.pointValue) &&
    usable(sizing.lot)
  ) {
    const candidate = finiteOrNull(
      (sizing.account * sizing.leverage) / (Math.abs(entry) * sizing.pointValue) / sizing.lot,
    );
    if (candidate !== null && candidate >= 0) {
      byLeverage = candidate;
    }
  }

  const quantity =
    byRisk !== null && byLeverage !== null
      ? roundTo(Math.min(byRisk, byLeverage), sizing.qtyPrecision)
      : null;

  const money = (distance: number): number | null =>
    quantity !== null ? finiteOrNull(distance * quantity * sizing.pointValue * sizing.lot) : null;

  const profit = money(targetDistance);
  const loss = money(-stopDistance);
  const riskReward = stopDistance > 0 ? finiteOrNull(targetDistance / stopDistance) : null;

  return {
    targetDistance,
    targetPercent: percent(targetDistance),
    stopDistance,
    stopPercent: percent(stopDistance),
    riskReward,
    riskSize,
    quantity,
    profit,
    loss,
    balanceAtTarget: profit !== null ? finiteOrNull(sizing.account + profit) : null,
    balanceAtStop: loss !== null ? finiteOrNull(sizing.account + loss) : null,
  };
}

/**
 * Whether the price reached the target or the stop between the bar after `from` and the bar `to`
 * (`to` clamped to the last), whichever came first. A bar reaching both counts as hitting the stop.
 * The entry bar `from` is not examined. `null` when `bars` is empty (`outcome`).
 */
export function positionOutcome(
  side: PositionSide,
  stop: number,
  target: number,
  bars: readonly PositionBar[],
  from: number,
  to: number,
): PositionOutcome | null {
  const lastBar = bars[bars.length - 1];
  if (lastBar === undefined) {
    return null;
  }
  const end = Math.min(to, bars.length - 1);
  const start = from + 1;
  for (let index = start; index <= end; index += 1) {
    const bar = bars[index];
    if (bar === undefined) continue;
    const hitStop = side === 'long' ? bar.low <= stop : bar.high >= stop;
    const hitTarget = side === 'long' ? bar.high >= target : bar.low <= target;
    if (hitStop) {
      return { kind: 'stop', bar: index };
    }
    if (hitTarget) {
      return { kind: 'target', bar: index };
    }
  }
  return { kind: 'open', last: lastBar.close };
}

/**
 * Whether a forecast from `source` (at bar `from`) to `target` (at bar `to`) came true, reading
 * bars after `from` up to `to`. `null` while either could still happen, or for empty bars / equal
 * source and target / non-finite prices (`forecast_result`).
 */
export function forecastResult(
  source: number,
  target: number,
  bars: readonly PositionBar[],
  from: number,
  to: number,
): ForecastResult | null {
  if (
    bars.length === 0 ||
    !(Number.isFinite(source) && Number.isFinite(target)) ||
    target === source
  ) {
    return null;
  }
  const up = target > source;
  const last = bars.length - 1;
  const end = Math.min(to, last);
  for (let index = from + 1; index <= end; index += 1) {
    const bar = bars[index];
    if (bar === undefined) continue;
    const reached = up ? bar.high >= target : bar.low <= target;
    if (reached) {
      return 'success';
    }
  }
  return to > from && last >= to ? 'failure' : null;
}

/** The profit or loss at `price` (negative for a loss), for an open or closed position (`profit_at`). */
export function profitAt(
  side: PositionSide,
  entry: number,
  price: number,
  quantity: number,
  sizing: PositionSizing,
): number | null {
  return finiteOrNull(
    positionSideSign(side) * (price - entry) * quantity * sizing.pointValue * sizing.lot,
  );
}
