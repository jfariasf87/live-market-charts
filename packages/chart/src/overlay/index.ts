// @md/chart/overlay: compared markets on a chart (DegenView's Compare). `createChart` attaches
// them: the lines under the main series, the last-value tags, and their say in the price range
// and the axis width. The app lists them with `setOverlayList`, feeds each one's bars through
// `overlayBars(id)` and reads `overlayLegend()`; the rules here tell it what an edit does to the
// axis mode.
import { formatPrice, priceFormatOf } from '@md/core/chart/format';
import type { ChartEngine } from '../engine/engine.ts';
import type { ContributorView, ScaleContributor } from '../engine/frame.ts';
import { tagLabel } from '../scale/index.ts';
import { compareLinesLayer, compareTagsLayer } from './paint.ts';
import { axisTagTexts, mainExtent, resolveOverlays } from './resolve.ts';

export { compareLinesLayer, compareTagsLayer, LONE_DOT_SCALE, onColor } from './paint.ts';
export {
  isListed,
  lastInView,
  type OverlayFrame,
  type OverlayLine,
  type OverlayView,
  overlayFrameOf,
  overlayLineText,
  overlayLineY,
  resolveOverlays,
} from './resolve.ts';
export {
  axisCannotCompare,
  modeAfterChange,
  revertsToRegular,
  takesOverlays,
} from './rules.ts';
export { type CompareTags, compareTags, spread, type Tag } from './tags.ts';

function frameOf(view: ContributorView) {
  return resolveOverlays({
    overlays: view.overlays,
    bars: view.bars,
    start: view.start,
    end: view.end,
    chartType: view.chartType,
    market: view.market,
  });
}

/**
 * The compared markets' say in the chart's scale (`ChartCard::view`, `frame_layout`): the lines on
 * the chart's scale, rebased as they are drawn, must fit the price range, and their last-value tags
 * the axis.
 */
export const overlayScaleContributor: ScaleContributor = {
  id: 'compare',
  main: (view) => (view.overlays.length === 0 ? null : mainExtent(frameOf(view))),
  axisTexts(view, basis) {
    if (view.overlays.length === 0) return [];
    const format = priceFormatOf(view.style);
    return axisTagTexts(
      frameOf(view),
      basis.mode,
      (price) => formatPrice(format, price),
      (price) => tagLabel(basis, format, price),
    );
  },
};

/**
 * Puts the compared markets on `engine`: their lines (`LAYERS.compare`), their tags (after the
 * last-price tag) and their scale contributor. Returns what takes them off again.
 */
export function attachOverlays(engine: ChartEngine): () => void {
  const removeContributor = engine.addContributor(overlayScaleContributor);
  engine.addLayer(compareLinesLayer);
  engine.addLayer(compareTagsLayer);
  return () => {
    removeContributor();
    engine.removeLayer(compareLinesLayer.id);
    engine.removeLayer(compareTagsLayer.id);
  };
}
