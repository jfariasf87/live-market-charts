// Ported from DegenView src/ui/pine/chart_render.rs (`bar_color_at`) and
// src/ui/chart/card/frame.rs (`paint_frame`'s `recolour`) (GPL-3.0-only).
// What a script's `barcolor()` does to the main series: the colour of each bar in view, for the
// series painter to hand its candles and bars. Kept apart from the Pine painters, which use the
// series' candle geometry, so the series painter can read it without an import cycle.
import {
  barCount,
  type CssColor,
  type DecodedPineOutput,
  type FrameState,
} from '../../api/index.ts';
import { packedCss } from '../../theme/index.ts';
import { resolvePineFrames } from '../panes/index.ts';
import { outputTail, seriesIndex } from './geometry.ts';

/**
 * `barcolor()` for visible candle `index` of `count` (the output's last bar `tail` bars past the
 * last of them, `outputTail`), if the script coloured it (`chart_render::bar_color_at`). A script may call
 * `barcolor()` more than once; the last call that gave the bar a colour (not `na`) wins.
 */
export function barColorAt(
  pine: Pick<DecodedPineOutput, 'barColors'>,
  count: number,
  tail: number,
  index: number,
): CssColor | null {
  for (let s = pine.barColors.length - 1; s >= 0; s -= 1) {
    const series = pine.barColors[s];
    if (series === undefined) continue;
    const slot = seriesIndex(series.colors.length, count + tail, index);
    if (slot === null) continue;
    const color = series.colors[slot];
    if (color !== undefined && Number.isFinite(color)) return packedCss(color >>> 0);
  }
  return null;
}

/**
 * The main series' recolour on `frame` (`frame_layout`'s `bar_color_outputs` and `paint_frame`'s
 * `recolour`): for a bar index into `frame.bars`, the colour `barcolor()` gives it, or `null` to
 * keep the chart's own. `barcolor()` colours the main chart's bars from wherever the script runs,
 * its own pane too, and the first visible script (in the order they were applied) that colours a
 * bar wins; only bars in view are recoloured. `null` when no visible script calls `barcolor()`.
 * The scripts are resolved once here, so the painter can ask bar by bar.
 */
export function frameBarColors(frame: FrameState): ((barIndex: number) => CssColor | null) | null {
  const outputs = resolvePineFrames(frame.pine).barColorOutputs.filter(
    (pine) => pine.barColors.length > 0,
  );
  if (outputs.length === 0) return null;
  const total = barCount(frame.bars);
  const start = Math.max(0, frame.window.start);
  const end = Math.min(total, frame.window.end);
  const count = end - start;
  const tails = outputs.map((pine) => outputTail(pine, frame.bars, end));
  return (barIndex) => {
    if (barIndex < start || barIndex >= end) return null;
    for (const [index, pine] of outputs.entries()) {
      const color = barColorAt(pine, count, tails[index] ?? 0, barIndex - start);
      if (color !== null) return color;
    }
    return null;
  };
}
