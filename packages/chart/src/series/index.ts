// The chart's own bars in its chart type, and the last-price tag. `createChart` calls
// `attachSeries` once per chart.
import type { ChartEngine } from '../engine/engine.ts';
import { lastPriceLayer, seriesLayer } from './paint.ts';

export {
  ColumnFold,
  candleHalfWidth,
  foldColumns,
  type SnappedCandle,
  type SnappedRows,
  sharesColumns,
  snapCandle,
  snapRows,
  UNCONFIRMED_ALPHA,
  WICK_WIDTH,
} from './geometry.ts';
export {
  barColor,
  type CandleFill,
  type CandleLook,
  candleLook,
  hollowLook,
  isRising,
  type Point,
  type SeriesPalette,
  type SideRun,
  splitAtLevel,
} from './look.ts';
export { lineDefaultColor } from './paint.ts';

/**
 * Puts the series painters on `engine`: the main series in `LAYERS.series` and the last-price tag
 * in `LAYERS.lastPrice`. Returns what takes them off again.
 */
export function attachSeries(engine: ChartEngine): () => void {
  engine.addLayer(seriesLayer);
  engine.addLayer(lastPriceLayer);
  return () => {
    engine.removeLayer(seriesLayer.id);
    engine.removeLayer(lastPriceLayer.id);
  };
}
