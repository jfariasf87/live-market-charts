// Where each chart of a layout is looking (`ChartConfig.viewport`). A view is not an edit: it has
// no undo step and does not mark the layout changed (`layoutFingerprint` leaves it out), but it is
// saved with the layout so a reload, a layout switch or another device opens the chart where it
// was. A new market or timeframe keeps only the zoom: the bars back and the price range were of
// the bars that went.
import type { ChartConfig, ChartId, LayoutContent, SavedViewport } from '@md/protocol/layout';

/** Whether two saved views put a chart in the same place. */
export function sameViewport(a: SavedViewport | undefined, b: SavedViewport | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.visibleBars === b.visibleBars &&
    a.rightOffset === b.rightOffset &&
    a.autoscaleZoom === b.autoscaleZoom &&
    a.priceRange?.minimum === b.priceRange?.minimum &&
    a.priceRange?.maximum === b.priceRange?.maximum
  );
}

/** `chart` looking at `viewport`, or as it was when it already does. */
function withViewport(chart: ChartConfig, viewport: SavedViewport | undefined): ChartConfig {
  if (sameViewport(chart.viewport, viewport)) return chart;
  const { viewport: _held, ...rest } = chart;
  return viewport === undefined ? rest : { ...rest, viewport };
}

/** `content` with each chart `views` names looking where it says; `content` itself when none moved. */
export function withViews(
  content: LayoutContent,
  views: ReadonlyMap<ChartId, SavedViewport | undefined>,
): LayoutContent {
  let moved = false;
  const charts = content.charts.map((chart) => {
    if (!views.has(chart.id)) return chart;
    const next = withViewport(chart, views.get(chart.id));
    if (next !== chart) moved = true;
    return next;
  });
  return moved ? { ...content, charts } : content;
}

/** Where every chart of `content` is looking, by id. */
export function viewsOf(content: LayoutContent): Map<ChartId, SavedViewport | undefined> {
  return new Map(content.charts.map((chart) => [chart.id, chart.viewport]));
}

/** What a chart keeps of its view on a new market or timeframe: the bars across it. */
export function zoomOnly(viewport: SavedViewport | undefined): SavedViewport | undefined {
  if (viewport?.visibleBars === undefined) return undefined;
  return { visibleBars: viewport.visibleBars };
}

/** `chart` on another market or timeframe: its view keeps the zoom alone. */
export function movedChart(chart: ChartConfig, next: ChartConfig): ChartConfig {
  return withViewport(next, zoomOnly(chart.viewport));
}
