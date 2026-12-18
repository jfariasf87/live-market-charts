// Drawings of the v1 tools as `@md/protocol/drawing` stores them: the anchors each tool holds, a
// sparse style within every limit, text within its length, and the switches as writers leave them
// (a default left out).
import {
  type Anchor,
  type ChannelLevel,
  type Drawing,
  type DrawingId,
  type DrawingStyle,
  type DrawingVisibility,
  type FibLevel,
  HORIZONTAL_ALIGNS,
  LINE_ENDS,
  MAX_BOX_WIDTH,
  MAX_FIB_LEVELS,
  MAX_LEVEL_RATIO,
  MAX_TEXT_CHARS,
  STATS_POSITIONS,
  STROKE_WIDTH_LIMITS,
  TEXT_ORIENTATIONS,
  TEXT_SIZE_LIMITS,
  V1_ANCHOR_RULES,
  V1_DRAWING_TOOL_IDS,
  type V1DrawingToolId,
  VERTICAL_ALIGNS,
  VISIBILITY_ROWS,
} from '@md/protocol/drawing';
import { LINE_DASHES } from '@md/protocol/layout';
import * as fc from 'fast-check';

/** `value`, with `-0` read as `0`: JSON cannot carry a negative zero, so a stored one is `0`. */
const unsigned0 = (value: number): number => value + 0;

/** A finite double within `[min, max]`, never `-0`. */
function finite(min: number, max: number): fc.Arbitrary<number> {
  return fc.double({ min, max, noNaN: true, noDefaultInfinity: true }).map(unsigned0);
}

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

/** Drawing ids as clients mint them: 1 to 64 letters, digits, `-` and `_`. */
export function drawingId(): fc.Arbitrary<DrawingId> {
  return fc.string({ unit: fc.constantFrom(...ID_CHARS), minLength: 1, maxLength: 64 });
}

/** Colours as `0xRRGGBBAA`. */
export function packedColor(): fc.Arbitrary<number> {
  return fc.integer({ min: -0x8000_0000, max: 0x7fff_ffff }).map((value) => value >>> 0);
}

/** 1970 to 2100, in milliseconds. */
const LAST_TIME_S = 4_102_444_800;

/** Anchors: a time in whole milliseconds and any finite price. */
export function anchor(): fc.Arbitrary<Anchor> {
  return fc.record({
    time: fc
      .tuple(fc.integer({ min: 0, max: LAST_TIME_S }), fc.integer({ min: 0, max: 999 }))
      .map(([seconds, millis]) => seconds * 1000 + millis),
    price: finite(-1e9, 1e9),
  });
}

const dash = fc.constantFrom(...LINE_DASHES);
const strokeWidth = finite(STROKE_WIDTH_LIMITS.min, STROKE_WIDTH_LIMITS.max);
const ratio = finite(-MAX_LEVEL_RATIO, MAX_LEVEL_RATIO);
/** Every key of a record optional. */
const optional: { requiredKeys: never[] } = { requiredKeys: [] };

function channelLevel(): fc.Arbitrary<ChannelLevel> {
  return fc.record({
    ratio,
    line: fc.record({ enabled: fc.boolean(), color: packedColor(), width: strokeWidth, dash }),
  });
}

function fibLevel(): fc.Arbitrary<FibLevel> {
  return fc.record({
    ratio,
    enabled: fc.boolean(),
    color: packedColor(),
    width: strokeWidth,
    dash,
  });
}

/** A position's account; its risk is a percentage of it (at most 100) unless said otherwise. */
const positionOptions = fc
  .record(
    {
      account: finite(0, 1e12),
      lot: finite(1e-9, 1e9),
      riskPercent: fc.boolean(),
      leverage: finite(0.01, 1_000),
      qtyPrecision: fc.integer({ min: 0, max: 8 }),
      compact: fc.boolean(),
      alwaysStats: fc.boolean(),
      profit: packedColor(),
      stop: packedColor(),
      success: packedColor(),
      failure: packedColor(),
      label: packedColor(),
    },
    optional,
  )
  .chain((options) =>
    fc
      .option(finite(0, (options.riskPercent ?? true) ? 100 : 1e12), { nil: undefined })
      .map((risk) => (risk === undefined ? options : { ...options, risk })),
  );

/**
 * Sparse styles (`DrawingStyle`): any subset of the fields, each within its limits. A style is
 * valid on any tool; a tool reads the fields it offers.
 */
export function drawingStyle(): fc.Arbitrary<DrawingStyle> {
  return fc.record(
    {
      stroke: fc.record({ color: packedColor(), width: strokeWidth, dash }, optional),
      fill: fc.record({ enabled: fc.boolean(), color: packedColor() }, optional),
      text: fc.record(
        {
          color: packedColor(),
          size: finite(TEXT_SIZE_LIMITS.min, TEXT_SIZE_LIMITS.max),
          bold: fc.boolean(),
          italic: fc.boolean(),
          align: fc.constantFrom(...HORIZONTAL_ALIGNS),
          valign: fc.constantFrom(...VERTICAL_ALIGNS),
          orientation: fc.constantFrom(...TEXT_ORIENTATIONS),
        },
        optional,
      ),
      extendLeft: fc.boolean(),
      extendRight: fc.boolean(),
      middleLine: fc.record(
        { enabled: fc.boolean(), color: packedColor(), width: strokeWidth, dash },
        optional,
      ),
      headStart: fc.constantFrom(...LINE_ENDS),
      headEnd: fc.constantFrom(...LINE_ENDS),
      middlePoint: fc.boolean(),
      priceLabels: fc.boolean(),
      stats: fc.record(
        {
          priceRange: fc.boolean(),
          percent: fc.boolean(),
          bars: fc.boolean(),
          time: fc.boolean(),
          distance: fc.boolean(),
          angle: fc.boolean(),
          position: fc.constantFrom(...STATS_POSITIONS),
          alwaysShow: fc.boolean(),
        },
        optional,
      ),
      pitchforkLevels: fc.array(channelLevel(), { minLength: 9, maxLength: 9 }),
      channelLevels: fc.array(channelLevel(), { minLength: 4, maxLength: 4 }),
      useOneColor: fc.boolean(),
      timeLabel: fc.boolean(),
      hideText: fc.boolean(),
      border: fc.record(
        { enabled: fc.boolean(), color: packedColor(), width: strokeWidth, dash },
        optional,
      ),
      wrap: fc.boolean(),
      boxWidth: finite(0, MAX_BOX_WIDTH),
      fib: fc.record(
        {
          levels: fc.array(fibLevel(), { maxLength: MAX_FIB_LEVELS }),
          reverse: fc.boolean(),
          logLevels: fc.boolean(),
          showLabels: fc.boolean(),
          showPrices: fc.boolean(),
          asPercent: fc.boolean(),
          labelH: fc.constantFrom(...HORIZONTAL_ALIGNS),
          labelV: fc.constantFrom(...VERTICAL_ALIGNS),
          trendLine: fc.boolean(),
        },
        optional,
      ),
      position: positionOptions,
      measure: fc.record(
        {
          price: fc.boolean(),
          percent: fc.boolean(),
          ticks: fc.boolean(),
          bars: fc.boolean(),
          time: fc.boolean(),
          volume: fc.boolean(),
          label: packedColor(),
        },
        optional,
      ),
    },
    optional,
  );
}

/**
 * Drawing text: any code points, mostly a few words, sometimes at the limit. `maxChars` is the
 * tool's limit in code points.
 */
export function drawingText(maxChars: number = MAX_TEXT_CHARS): fc.Arbitrary<string> {
  return fc.oneof(
    { weight: 9, arbitrary: fc.string({ unit: 'binary', maxLength: Math.min(40, maxChars) }) },
    {
      weight: 1,
      arbitrary: fc.string({
        unit: 'binary',
        minLength: Math.max(0, maxChars - 10),
        maxLength: maxChars,
      }),
    },
  );
}

/**
 * Visibilities as writers store them: only the rows that hide the drawing (`false`), never all
 * seven, so it still shows somewhere.
 */
export function drawingVisibility(): fc.Arbitrary<DrawingVisibility> {
  return fc
    .subarray([...VISIBILITY_ROWS], { maxLength: VISIBILITY_ROWS.length - 1 })
    .map((hidden) => Object.fromEntries(hidden.map((row) => [row, false])));
}

/** What `v1Drawing` draws. */
export interface V1DrawingOptions {
  /** Only this tool's drawings; default any v1 tool. */
  readonly tool?: V1DrawingToolId;
  /** The most anchors a path or a brush gets (their rule allows 5,000). Default 16. */
  readonly maxAnchors?: number;
}

/**
 * Drawings of the v1 tools (`Drawing`): each with as many anchors as its tool holds
 * (`V1_ANCHOR_RULES`), and optionally a style, text, a lock, hidden, and a visibility. Every one
 * parses with `Drawing` unchanged.
 */
export function v1Drawing(options: V1DrawingOptions = {}): fc.Arbitrary<Drawing> {
  const tool =
    options.tool === undefined
      ? fc.constantFrom(...V1_DRAWING_TOOL_IDS)
      : fc.constant(options.tool);
  const maxAnchors = options.maxAnchors ?? 16;
  return tool.chain((name) => {
    const rule = V1_ANCHOR_RULES[name];
    return fc.record(
      {
        id: drawingId(),
        tool: fc.constant(name),
        anchors: fc.array(anchor(), {
          minLength: rule.min,
          maxLength: Math.max(rule.min, Math.min(rule.max, maxAnchors)),
        }),
        style: drawingStyle(),
        text: drawingText(),
        locked: fc.constant(true),
        hidden: fc.constant(true),
        visibility: drawingVisibility(),
      },
      { requiredKeys: ['id', 'tool', 'anchors'] },
    );
  });
}
