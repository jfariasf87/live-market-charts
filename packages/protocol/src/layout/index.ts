// @md/protocol/layout: saved layouts, each chart's configuration and the routes that store them.
//
// Field conventions. Documents (`Layout`, `ChartConfig`, `PineInstanceConfig`, `CompareOverlay`)
// carry every field; an optional one is absent only where absence means something (no title, no
// script reference). Looks (`ChartStyle`, `CanvasSettings`, `SavedViewport`) are sparse: every
// field is optional, an absent one takes the documented default collected in `*_DEFAULTS`, and
// writers leave out what is at its default, so a chart nobody customised stays small and follows
// later defaults. Every object keeps the fields this version does not know (`z.looseObject`), so a
// client older than the one that wrote a layout writes them back untouched; their types (`Known`)
// leave them out, so a misspelt field is still a type error. Colours are `PackedColor`
// (`0xRRGGBBAA`), DegenView's `[r, g, b, a]` packed; names and enum values keep DegenView's stored
// spellings in snake_case.
export * from './canvas.ts';
export * from './chart-type.ts';
export * from './ids.ts';
export * from './layout.ts';
export * from './overlay.ts';
export * from './pine.ts';
export * from './routes.ts';
export * from './scale.ts';
