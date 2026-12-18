// Ported from DegenView src/ui/pine/{chart_render,geometry}.rs (GPL-3.0-only).
// @md/chart/pine/drawings: a script's drawing objects. `attachPineSeries` paints them in each
// script's own pass (lines, labels, boxes, polylines, line fills) and its tables over the user's
// drawings, and shows the tooltips a script gave its labels and table cells. This is their
// geometry, for anything that draws a label or a table as Pine does, and the tooltip's timing.
export * from './geometry.ts';
export type { HoverTarget } from './paint.ts';
export { TOOLTIP_DELAY, TOOLTIP_MAX_WIDTH } from './tooltip.ts';
