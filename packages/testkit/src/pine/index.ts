// What a test double of a `PineEngine` answers with when the script does not matter: a declaration
// with nothing declared, and an output with nothing in it.
import type { Declaration, PineOutputSnapshot } from '@md/protocol/pine';

/** The declaration of an indicator that declares nothing (the scanner's default). */
export const DEFAULT_DECLARATION: Declaration = Object.freeze({
  scriptType: 'indicator',
  pineVersion: null,
  title: '',
  shortTitle: null,
  overlay: false,
  format: null,
  precision: null,
  maxBarsBack: null,
  maxLinesCount: null,
  maxLabelsCount: null,
  maxBoxesCount: null,
  maxPolylinesCount: null,
  behindChart: null,
  strategy: null,
});

/** An output with no bars and nothing drawn. */
export const EMPTY_OUTPUT_SNAPSHOT: PineOutputSnapshot = Object.freeze({
  overlay: false,
  barCount: 0,
  behindChart: false,
  plots: [],
  hlines: [],
  markers: [],
  arrows: [],
  backgrounds: [],
  barColors: [],
  fills: [],
  candles: [],
  lines: [],
  labels: [],
  boxes: [],
  linefills: [],
  polylines: [],
  tables: [],
  strategy: null,
});
