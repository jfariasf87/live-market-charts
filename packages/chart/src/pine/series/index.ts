// Ported from DegenView src/ui/pine/{chart_render,geometry}.rs, src/pine/outputs/{mod,visuals}.rs,
// src/ui/chart/card/{frame,scripts}.rs (GPL-3.0-only).
// A script's outputs on the chart and in its panes: series, drawing objects, tables and the
// tooltips it gave. `createChart` calls `attachPineSeries` once per chart; the main series asks
// `frameBarColors` for the bars `barcolor()` recolours.
import type { ChartEngine } from '../../engine/engine.ts';
import { pineTooltipLayer } from '../drawings/tooltip.ts';
import { pineScaleContributor } from '../panes/index.ts';
import { pineBehindLayer, pineFrontLayer, pinePanesLayer, pineTablesLayer } from './paint.ts';

export { frameBarColors } from './bar-colors.ts';

/**
 * Puts the Pine painters on `engine` (`LAYERS.pineBehind`, `pineFront`, `pineTables` and `panes`,
 * and the tooltip over everything), and the scale contributors their values need. Returns what
 * takes them off again.
 */
export function attachPineSeries(engine: ChartEngine): () => void {
  const removeContributor = engine.addContributor(pineScaleContributor);
  const layers = [
    pineBehindLayer,
    pineFrontLayer,
    pineTablesLayer,
    pinePanesLayer,
    pineTooltipLayer(engine.hits),
  ];
  for (const layer of layers) engine.addLayer(layer);
  return () => {
    for (const layer of layers) engine.removeLayer(layer.id);
    removeContributor();
  };
}
