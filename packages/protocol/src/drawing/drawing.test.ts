import { describe, expect, it } from 'vitest';
import {
  CHANNEL_DEFAULT_LEVELS,
  Drawing,
  DrawingVisibility,
  FIB_RETRACEMENT_LEVELS,
  isReadableDrawing,
  MAX_POINTS,
  MarketDrawings,
  PITCHFORK_DEFAULT_LEVELS,
  ReplaceDrawingsBody,
  type UnreadableDrawing,
  V1_ANCHOR_RULES,
  V1_DRAWING_TOOL_IDS,
  type V1DrawingToolId,
  VISIBILITY_ROWS,
} from './index.ts';

const roundTrip = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

const HOUR = 3_600_000;
const T0 = 1_700_000_000_000;
/** The anchor `hours` after the first bar, at `price`. */
const at = (hours: number, price: number) => ({ time: T0 + hours * HOUR, price });

/** One drawing of every v1 tool, styled as a user would leave it. */
const V1_DRAWINGS = {
  trend_line: {
    id: 'trend',
    tool: 'trend_line',
    anchors: [at(0, 64_000), at(12, 66_500)],
    style: {
      stroke: { color: 0x0a84ffff, width: 1.5 },
      text: { color: 0x0a84ffff, valign: 'bottom' },
      extendRight: true,
    },
    text: 'support',
  },
  ray: {
    id: 'ray',
    tool: 'ray',
    anchors: [at(2, 65_000), at(8, 65_800)],
    style: { extendRight: true, text: { valign: 'bottom' }, stats: { position: 'right' } },
  },
  extended_line: {
    id: 'extended',
    tool: 'extended_line',
    anchors: [at(3, 64_200), at(9, 64_900)],
    style: { extendLeft: true, extendRight: true },
  },
  horizontal_line: {
    id: 'level',
    tool: 'horizontal_line',
    anchors: [at(5, 67_000)],
    style: { priceLabels: true, text: { size: 12, valign: 'top' } },
    text: 'resistance',
  },
  horizontal_ray: {
    id: 'level-ray',
    tool: 'horizontal_ray',
    anchors: [at(6, 63_500)],
    style: { priceLabels: true },
  },
  vertical_line: {
    id: 'event',
    tool: 'vertical_line',
    anchors: [at(7, 65_000)],
    style: {
      timeLabel: true,
      text: { align: 'right', valign: 'top', orientation: 'vertical' },
    },
    text: 'CPI',
  },
  crossline: {
    id: 'cross',
    tool: 'crossline',
    anchors: [at(4, 64_750)],
    style: { priceLabels: true, timeLabel: true },
  },
  parallel_channel: {
    id: 'channel',
    tool: 'parallel_channel',
    anchors: [at(0, 63_000), at(10, 65_000), at(4, 64_500)],
    style: {
      fill: { enabled: true },
      middleLine: { enabled: true },
      channelLevels: CHANNEL_DEFAULT_LEVELS.map((level, index) =>
        index === 0 ? { ...level, line: { ...level.line, enabled: true } } : level,
      ),
      text: { align: 'left', valign: 'bottom' },
    },
  },
  pitchfork: {
    id: 'fork',
    tool: 'pitchfork',
    anchors: [at(0, 62_000), at(5, 66_000), at(9, 63_500)],
    style: { stroke: { color: 0xf23645ff }, fill: { enabled: true, color: 0xf2364533 } },
  },
  schiff_pitchfork: {
    id: 'schiff',
    tool: 'schiff_pitchfork',
    anchors: [at(1, 62_500), at(6, 66_200), at(10, 63_900)],
    style: {
      pitchforkLevels: PITCHFORK_DEFAULT_LEVELS.map((level) =>
        level.ratio === 0.618 ? { ...level, line: { ...level.line, enabled: true } } : level,
      ),
    },
  },
  modified_schiff_pitchfork: {
    id: 'modified-schiff',
    tool: 'modified_schiff_pitchfork',
    anchors: [at(2, 62_800), at(7, 66_400), at(11, 64_100)],
    style: { useOneColor: true },
  },
  inside_pitchfork: {
    id: 'inside',
    tool: 'inside_pitchfork',
    anchors: [at(3, 63_000), at(8, 66_600), at(12, 64_300)],
    locked: true,
  },
  fib_retracement: {
    id: 'retracement',
    tool: 'fib_retracement',
    anchors: [at(0, 62_000), at(14, 68_000)],
    style: {
      stroke: { color: 0x787b86ff, dash: 'dashed' },
      fill: { enabled: true, color: 0x787b8633 },
      text: { size: 12 },
      fib: { asPercent: true, levels: FIB_RETRACEMENT_LEVELS.slice(0, 7) },
    },
    hidden: true,
  },
  fib_extension: {
    id: 'extension',
    tool: 'fib_extension',
    anchors: [at(0, 62_000), at(8, 67_000), at(12, 64_000)],
    style: { fib: { reverse: true, showPrices: false, labelH: 'right' } },
    visibility: { weeks: false, months: false },
  },
  rectangle: {
    id: 'box',
    tool: 'rectangle',
    anchors: [at(2, 63_000), at(9, 65_500)],
    style: { stroke: { color: 0x9c27b0ff }, fill: { enabled: true, color: 0x9c27b033 } },
    text: 'range',
  },
  ellipse: {
    id: 'oval',
    tool: 'ellipse',
    anchors: [at(4, 64_000), at(7, 65_000)],
    style: { stroke: { color: 0xf23645ff }, fill: { enabled: true, color: 0xf2364533 } },
  },
  path: {
    id: 'path',
    tool: 'path',
    anchors: [at(0, 64_000), at(2, 64_800), at(4, 64_300), at(6, 65_200)],
    style: { headEnd: 'arrow' },
  },
  brush: {
    id: 'stroke',
    tool: 'brush',
    anchors: [
      at(1, 64_000),
      at(1.1, 64_050),
      at(1.25, 64_120),
      at(1.5, 64_100),
      at(1.75, 64_180),
      at(2, 64_260),
    ],
    style: { stroke: { color: 0xff9f0aff, width: 3 } },
  },
  arrow: {
    id: 'arrow',
    tool: 'arrow',
    anchors: [at(3, 63_800), at(6, 65_400)],
    style: {
      headEnd: 'arrow',
      priceLabels: true,
      stats: { priceRange: true, percent: true, bars: true, alwaysShow: true },
    },
  },
  text: {
    id: 'note',
    tool: 'text',
    anchors: [at(5, 66_000)],
    style: {
      fill: { color: 0x2962ff40 },
      border: { color: 0x707070ff },
      boxWidth: 200,
      text: { align: 'left' },
    },
    text: 'Breakout above the weekly high 📈',
  },
  price_label: {
    id: 'price',
    tool: 'price_label',
    anchors: [at(8, 65_120.5)],
    style: {
      fill: { enabled: true, color: 0x2962ffff },
      border: { enabled: true },
      text: { color: 0xffffffff, bold: true },
    },
  },
  long_position: {
    id: 'long',
    tool: 'long_position',
    // Entry, then the target and the stop at the box's right edge.
    anchors: [at(4, 64_000), at(28, 66_560), at(28, 62_720)],
    style: {
      stroke: { color: 0x808080ff, width: 1 },
      text: { color: 0xffffffff, size: 12 },
      priceLabels: true,
      position: { account: 25_000, risk: 2, leverage: 5 },
    },
  },
  short_position: {
    id: 'short',
    tool: 'short_position',
    anchors: [at(4, 64_000), at(28, 61_440), at(28, 65_280)],
    // An amount at risk may be more than 100.
    style: { position: { riskPercent: false, risk: 500, compact: true } },
  },
  date_and_price_range: {
    id: 'measure',
    tool: 'date_and_price_range',
    anchors: [at(1, 63_200), at(10, 65_900)],
    style: {
      stroke: { width: 2 },
      fill: { enabled: true, color: 0x2962ff66 },
      text: { size: 12 },
      measure: { volume: false, ticks: false },
    },
  },
} satisfies Record<V1DrawingToolId, Drawing>;

/** `drawing` with `count` anchors, cycling through its own. */
const withAnchors = (drawing: Drawing, count: number): Drawing => ({
  ...drawing,
  anchors: Array.from({ length: count }, (_, index) => at(index, 64_000 + index)),
});

describe('drawing', () => {
  it('round-trips a drawing of every v1 tool', () => {
    expect(Object.keys(V1_DRAWINGS).sort()).toEqual([...V1_DRAWING_TOOL_IDS].sort());
    for (const drawing of Object.values(V1_DRAWINGS)) {
      expect(Drawing.parse(roundTrip(drawing)), drawing.tool).toEqual(drawing);
    }
  });

  it('keeps a market’s drawings as one set, bottom first', () => {
    const set = {
      market: { source: 'binance', symbol: 'BTCUSDT' },
      revision: 7,
      drawings: Object.values(V1_DRAWINGS),
    } satisfies MarketDrawings;
    const back = MarketDrawings.parse(roundTrip(set));
    expect(back).toEqual(set);
    expect(back.drawings.map((drawing) => drawing.id)).toEqual(set.drawings.map((d) => d.id));
    const empty = { market: set.market, revision: 0, drawings: [] };
    expect(MarketDrawings.parse(empty)).toEqual(empty);
  });

  it('refuses a v1 drawing with one anchor too few or too many', () => {
    for (const drawing of Object.values(V1_DRAWINGS)) {
      const rule = V1_ANCHOR_RULES[drawing.tool];
      expect(Drawing.safeParse(withAnchors(drawing, rule.min - 1)).success, drawing.tool).toBe(
        false,
      );
      if (rule.max < MAX_POINTS) {
        expect(Drawing.safeParse(withAnchors(drawing, rule.max + 1)).success, drawing.tool).toBe(
          false,
        );
      }
      expect(Drawing.safeParse(withAnchors(drawing, rule.min)).success, drawing.tool).toBe(true);
    }
    expect(Drawing.safeParse(withAnchors(V1_DRAWINGS.brush, MAX_POINTS)).success).toBe(true);
    expect(Drawing.safeParse(withAnchors(V1_DRAWINGS.brush, MAX_POINTS + 1)).success).toBe(false);
  });

  it('says which tool wanted how many anchors', () => {
    const result = Drawing.safeParse(withAnchors(V1_DRAWINGS.pitchfork, 2));
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['anchors'],
        message: 'A pitchfork drawing has 3 anchors, not 2.',
      }),
    ]);
  });

  it('parses a reserved tool’s drawing with its own data kept', () => {
    const pattern = {
      id: 'xabcd',
      tool: 'xabcd_pattern',
      anchors: [at(0, 1), at(1, 3), at(2, 2), at(3, 4), at(4, 2.5)],
      style: { pattern: { labels: false, precision: 5 } },
    };
    expect(roundTrip(Drawing.parse(pattern))).toEqual(pattern);
    // A table pinned to the screen has no anchor at all.
    const table = {
      id: 'table',
      tool: 'table',
      anchors: [],
      table: { cells: [['Entry', '64,000']], screen: { x: 0.1, y: 0.2 } },
    };
    expect(roundTrip(Drawing.parse(table))).toEqual(table);
  });

  it('refuses the ruler and a tool DegenView does not have', () => {
    for (const tool of ['ruler', 'wolfe_wave', 'cursor', 'TrendLine']) {
      const drawing = { ...V1_DRAWINGS.trend_line, tool };
      expect(Drawing.safeParse(drawing).success, tool).toBe(false);
    }
  });

  it('keeps every field it does not know through a parse, an edit and a write', () => {
    const newer = {
      id: 'future',
      tool: 'trend_line',
      anchors: [
        { time: T0, price: 1, bar: 0 },
        { time: T0 + HOUR, price: 2, bar: 1 },
      ],
      since: 3,
      shadow: { blur: 4, color: 0x000000ff },
      style: {
        stroke: { color: 0x0a84ffff, cap: 'round' },
        glow: 2,
        text: { size: 12, outline: true },
      },
      visibility: { weeks: false, seconds: false },
    };
    const parsed = Drawing.parse(roundTrip(newer));
    expect(roundTrip(parsed)).toEqual(newer);
    // An edit made by spreading keeps them too.
    const locked = { ...parsed, locked: true, style: { ...parsed.style, extendRight: true } };
    expect(roundTrip(Drawing.parse(locked))).toEqual({
      ...newer,
      locked: true,
      style: { ...newer.style, extendRight: true },
    });
  });

  it('still checks the fields it knows on a newer drawing', () => {
    const newer = { ...V1_DRAWINGS.trend_line, shadow: { blur: 4 } };
    expect(Drawing.safeParse({ ...newer, style: { stroke: { width: 99 } } }).success).toBe(false);
    expect(Drawing.safeParse({ ...newer, locked: 'yes' }).success).toBe(false);
  });

  it('counts text in characters, longer on a note', () => {
    const text = (value: string, tool: Drawing['tool'] = 'text') => ({
      ...V1_DRAWINGS.text,
      tool,
      text: value,
    });
    expect(Drawing.safeParse(text('x'.repeat(500))).success).toBe(true);
    expect(Drawing.safeParse(text('x'.repeat(501))).success).toBe(false);
    // 500 emoji are 1,000 UTF-16 units and still 500 characters.
    expect(Drawing.safeParse(text('📈'.repeat(500))).success).toBe(true);
    expect(Drawing.safeParse(text('x'.repeat(2_000), 'note')).success).toBe(true);
    expect(Drawing.safeParse(text('x'.repeat(2_001), 'note')).success).toBe(false);
  });

  it('refuses an anchor that is not a time and a price', () => {
    const line = V1_DRAWINGS.trend_line;
    const [, second] = line.anchors;
    for (const first of [
      { time: -1, price: 1 },
      { time: T0 + 0.5, price: 1 },
      { time: T0, price: Number.POSITIVE_INFINITY },
      { time: T0, price: Number.NaN },
      { time: T0 },
    ]) {
      expect(Drawing.safeParse({ ...line, anchors: [first, second] }).success).toBe(false);
    }
  });

  it('refuses two drawings with one id in a set', () => {
    const set = {
      market: { source: 'okx', symbol: 'BTC-USDT' },
      revision: 1,
      drawings: [V1_DRAWINGS.rectangle, { ...V1_DRAWINGS.ellipse, id: V1_DRAWINGS.rectangle.id }],
    };
    expect(MarketDrawings.safeParse(set).success).toBe(false);
  });

  it('types the fields it knows, so a misspelt one does not compile', () => {
    const drawing: Drawing = {
      id: 'typed',
      tool: 'horizontal_line',
      anchors: [at(0, 1)],
      // @ts-expect-error `lockd` is not a field of a drawing.
      lockd: true,
    };
    expect(drawing.id).toBe('typed');
  });
});

describe('rows a newer version wrote', () => {
  const BTC = { source: 'binance', symbol: 'BTCUSDT' } as const;
  const future = {
    id: 'wave-9',
    tool: 'wolfe_wave',
    since: 3,
    points: [at(0, 1), at(1, 3), at(2, 2), at(3, 4), at(4, 2.5)],
    style: { stroke: { color: 0x2962ffff }, wave: { degree: 'minor' } },
  };
  const stored = {
    market: BTC,
    revision: 4,
    drawings: [V1_DRAWINGS.trend_line, future, V1_DRAWINGS.rectangle],
  };

  it('keeps a row whose tool it does not know, verbatim and in its place', () => {
    const set = MarketDrawings.parse(roundTrip(stored));
    expect(roundTrip(set)).toEqual(stored);
    expect(set.drawings.map((row) => isReadableDrawing(row))).toEqual([true, false, true]);
    const drawn: Drawing[] = set.drawings.filter(isReadableDrawing);
    expect(drawn.map((drawing) => drawing.id)).toEqual(['trend', 'box']);
  });

  it('writes the row back unchanged when the set is replaced', () => {
    const body = { ...stored, revision: 4 };
    expect(roundTrip(ReplaceDrawingsBody.parse(roundTrip(body)))).toEqual(body);
  });

  it('keeps fields of the set it does not know', () => {
    const newer = { ...stored, folders: [{ name: 'Swing', ids: ['trend'] }] };
    expect(roundTrip(MarketDrawings.parse(roundTrip(newer)))).toEqual(newer);
  });

  it('still refuses a damaged row of a known tool, and the set with it', () => {
    const damaged = (row: unknown) =>
      MarketDrawings.safeParse({ ...stored, drawings: [V1_DRAWINGS.rectangle, row] }).success;
    expect(damaged(withAnchors(V1_DRAWINGS.trend_line, 1))).toBe(false);
    expect(damaged({ ...V1_DRAWINGS.trend_line, tool: 'ruler' })).toBe(false);
    expect(damaged({ ...V1_DRAWINGS.text, text: 'x'.repeat(501) })).toBe(false);
    // An unknown tool's row still has an id and names its tool.
    expect(damaged({ tool: 'wolfe_wave' })).toBe(false);
    expect(damaged({ id: 'x', tool: '' })).toBe(false);
    expect(damaged({ id: 'x' })).toBe(false);
    expect(damaged('garbage')).toBe(false);
    expect(damaged(future)).toBe(true);
  });

  it('keeps ids unique across drawings and unreadable rows', () => {
    const twin = { ...future, id: V1_DRAWINGS.trend_line.id };
    expect(
      MarketDrawings.safeParse({ ...stored, drawings: [V1_DRAWINGS.trend_line, twin] }).success,
    ).toBe(false);
  });

  it('never reads such a row as a drawing', () => {
    expect(Drawing.safeParse(future).success).toBe(false);
    const row: UnreadableDrawing = { id: 'wave-9', tool: 'wolfe_wave' };
    // @ts-expect-error an unreadable row is not a drawing.
    const asDrawing: Drawing = row;
    expect(asDrawing.id).toBe('wave-9');
  });
});

describe('visibility', () => {
  it('has one switch per row, in the order the Visibility page lists them', () => {
    expect(Object.keys(DrawingVisibility.shape)).toEqual([...VISIBILITY_ROWS]);
  });

  it('shows a drawing everywhere unless a row says false', () => {
    expect(DrawingVisibility.parse({})).toEqual({});
    expect(DrawingVisibility.parse({ minutes: false, hours: true })).toEqual({
      minutes: false,
      hours: true,
    });
  });

  it('refuses hiding a drawing on every row', () => {
    const nowhere = {
      minutes: false,
      hours: false,
      days: false,
      weeks: false,
      months: false,
      quarters: false,
      years: false,
    };
    expect(DrawingVisibility.safeParse(nowhere).success).toBe(false);
    expect(DrawingVisibility.safeParse({ ...nowhere, years: true }).success).toBe(true);
  });
});
