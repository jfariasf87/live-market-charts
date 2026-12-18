// Ported from DegenView src/ui/workspace/tool_sidebar.rs (`tool_icon`) and src/ui/icons.rs (the
// tools' glyphs) (GPL-3.0-only).
// The glyph each tool has on the rail, in its menu, on the sheet and on the favorites bar: a few
// strokes in a 16-unit box, bare, in the text colour (ui-style.md, Icons stand alone). The cursors
// and the rail's options are lucide's.
import { RULER_TOOL_ID, type V1DrawingToolId } from '@md/protocol/drawing';
import { Ruler, ZoomIn } from 'lucide-react';
import type { RailTool } from './tools.ts';

/** Each tool's strokes: SVG path data in a 16 × 16 box. Dots are short round-capped strokes. */
const PATHS: Readonly<Record<V1DrawingToolId, readonly string[]>> = {
  trend_line: ['M3 13L13 3', 'M3 13h.01', 'M13 3h.01'],
  ray: ['M3 12L15 4', 'M3 12h.01'],
  extended_line: ['M1 14L15 2', 'M5.5 10.2h.01', 'M10.5 5.8h.01'],
  horizontal_line: ['M1 8h14', 'M8 8h.01'],
  horizontal_ray: ['M4 8h11', 'M4 8h.01'],
  vertical_line: ['M8 1v14', 'M8 8h.01'],
  crossline: ['M1 8h14', 'M8 1v14'],
  parallel_channel: ['M2 10L10 3', 'M6 13L14 6', 'M4 11.5L12 4.5'],
  pitchfork: ['M2 8h2', 'M4 8L14 5', 'M4 8L14 11', 'M8 3.5L10 12.5'],
  schiff_pitchfork: ['M2 10h3', 'M5 10L14 6', 'M5 10L14 13', 'M8 4L10 13'],
  modified_schiff_pitchfork: ['M2 9h3', 'M5 9L14 5', 'M5 9L14 12', 'M7.5 3.5L10 12'],
  inside_pitchfork: ['M3 8L14 8', 'M3 8L14 4', 'M3 8L14 12'],
  fib_retracement: ['M2 3h12', 'M2 6.5h12', 'M2 9.5h12', 'M2 13h12'],
  fib_extension: ['M2 13L6 4L9 9', 'M9 3h5', 'M9 7h5', 'M9 11h5'],
  rectangle: ['M2.5 4h11v8h-11z'],
  ellipse: ['M8 3.5c3.6 0 6 2 6 4.5s-2.4 4.5-6 4.5-6-2-6-4.5 2.4-4.5 6-4.5z'],
  path: ['M2 12L6 5L10 10L14 4'],
  brush: ['M2 12c2-1 3-6 5-6s1.5 5 3.5 5 2.5-4 3.5-6'],
  arrow: ['M3 13L13 3', 'M7.5 3H13v5.5'],
  text: ['M3 4h10', 'M8 4v9', 'M6 13h4'],
  price_label: ['M5 4h9v8H5L2 8z', 'M7 8h4'],
  long_position: ['M2 2.5h12v6H2z', 'M2 8.5h12v5H2z', 'M5.5 6.5L8 4.5l2.5 2'],
  short_position: ['M2 2.5h12v5H2z', 'M2 7.5h12v6H2z', 'M5.5 9.5L8 11.5l2.5-2'],
  date_and_price_range: ['M3 3h10v10H3z', 'M8 5v6', 'M5 8h6'],
};

/** The glyph of a drawing tool. */
export function ToolGlyph({
  tool,
  size = 18,
}: {
  readonly tool: RailTool;
  readonly size?: number;
}) {
  if (tool === RULER_TOOL_ID) return <Ruler size={size} aria-hidden />;
  if (tool === 'zoom_in') return <ZoomIn size={size} aria-hidden />;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {PATHS[tool].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
