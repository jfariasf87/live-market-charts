// @md/chart/sync: the charts of one layout linked (DegenView's linked charts, chart-sync.md):
// panning and zooming one carries over to the others by time, across timeframes, widths and
// histories, and the crosshair is shared at the instant it points at. The app makes one
// `ChartLinks` per layout, adds each chart's handle, and hands it the layout's `timeSync` and
// `linking.crosshair` as they change.
export {
  ChartLinks,
  type ChartLinksOptions,
  columnTime,
  instantAt,
  type LinkedChart,
} from './links.ts';
