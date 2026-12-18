// The compared markets' rows as the chart has them, kept as they were while nothing in them
// changed: the chart is asked again on every move of the view and every live bar, and a new list
// of the same rows would render the chart and its page again each time (a pan's every frame).
import type { OverlayLegendEntry } from '@md/chart/api';

/** Whether two readings of `overlayLegend()` hold the same rows, in the same order. */
export function sameLegend(
  a: readonly OverlayLegendEntry[],
  b: readonly OverlayLegendEntry[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((row, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      row.id === other.id &&
      row.state === other.state &&
      Object.is(row.lastPrice, other.lastPrice)
    );
  });
}

/** The state update to the rows `next`: the held list stays when its rows are the same. */
export function keepSameLegend(
  next: readonly OverlayLegendEntry[],
): (held: readonly OverlayLegendEntry[]) => readonly OverlayLegendEntry[] {
  return (held) => (sameLegend(held, next) ? held : next);
}
