// @md/protocol/drawing: what a user draws on a market, the commands that edit it, and the routes
// that store it.
//
// A drawing is a tool, its anchors in placement order, and a sparse style: every style field is
// optional, an absent one takes `DRAWING_STYLE_DEFAULTS`, and writers leave out what is at its
// default. Unknown fields pass through every object of a drawing, so a newer version's drawing is
// kept whole, and a row whose tool this version does not know at all stays in its market's set as
// an `UnreadableDrawing`, verbatim and in its place. Colours are `PackedColor` (`0xRRGGBBAA`),
// DegenView's `[r, g, b, a]` packed; tool ids and enum values keep DegenView's spellings in
// snake_case.
export * from './command.ts';
export * from './drawing.ts';
export * from './routes.ts';
export * from './style.ts';
export * from './tool.ts';
