import { Candle, MarketRef, TIMEFRAME_PATTERN, Timeframe } from '@md/protocol/base';
import {
  Drawing,
  DrawingCommand,
  DrawingCommandBatch,
  isReadableDrawing,
  StoredDrawing,
  V1_ANCHOR_RULES,
  V1_DRAWING_TOOL_IDS,
} from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import {
  candleSeries,
  canonicalTimeframe,
  drawingCommand,
  drawingCommandBatch,
  fc,
  marketRef,
  v1Drawing,
} from './index.ts';

// A fixed seed: every run checks the same values, so a failure reproduces.
fc.configureGlobal({ seed: 0x4d30_3036 });

/** `schema` accepts `value` and gives it back unchanged. */
function parsesUnchanged(schema: { parse(value: unknown): unknown }, value: unknown): void {
  expect(schema.parse(value)).toEqual(value);
}

describe('arbitraries', () => {
  it('candle series parse as candles and hold their bodies on a time grid', () => {
    fc.assert(
      fc.property(candleSeries({ forming: true }), (series) => {
        expect(series.length).toBeGreaterThan(0);
        series.forEach((candle, index) => {
          parsesUnchanged(Candle, candle);
          expect(candle.low).toBeGreaterThan(0);
          expect(candle.low).toBeLessThanOrEqual(Math.min(candle.open, candle.close));
          expect(candle.high).toBeGreaterThanOrEqual(Math.max(candle.open, candle.close));
          const before = series[index - 1];
          if (before !== undefined) {
            expect(candle.openTime).toBeGreaterThan(before.openTime);
            expect(candle.open).toBe(before.close);
            expect(before.closeTime).toBe(candle.openTime - 1);
          }
        });
      }),
    );
  });

  it('candle series take the spacing and length asked for', () => {
    fc.assert(
      fc.property(candleSeries({ spacingMs: 900_000, minLength: 3, maxLength: 5 }), (series) => {
        expect(series.length).toBeGreaterThanOrEqual(3);
        expect(series.length).toBeLessThanOrEqual(5);
        expect(series.every((candle) => candle.openTime % 900_000 === 0)).toBe(true);
      }),
    );
    expect(() => candleSeries({ spacingMs: 0 })).toThrow(RangeError);
  });

  it('timeframes parse and are canonical', () => {
    fc.assert(
      fc.property(canonicalTimeframe(), (timeframe) => {
        parsesUnchanged(Timeframe, timeframe);
        expect(timeframe).toMatch(TIMEFRAME_PATTERN);
        const minutes = /^(\d+)m$/.exec(timeframe)?.[1];
        if (minutes !== undefined) expect(Number(minutes) % 60).not.toBe(0);
        if (timeframe.endsWith('M')) expect(timeframe).not.toBe('12M');
      }),
    );
  });

  it('market refs parse unchanged', () => {
    fc.assert(fc.property(marketRef(), (market) => parsesUnchanged(MarketRef, market)));
  });

  it('v1 drawings parse unchanged, as drawings and as stored rows', () => {
    fc.assert(
      fc.property(v1Drawing(), (drawing) => {
        parsesUnchanged(Drawing, drawing);
        parsesUnchanged(StoredDrawing, drawing);
        expect(isReadableDrawing(drawing)).toBe(true);
        expect(V1_DRAWING_TOOL_IDS).toContain(drawing.tool);
      }),
    );
  });

  it('a tool asked for draws only its own drawings, with its anchors', () => {
    for (const tool of V1_DRAWING_TOOL_IDS) {
      fc.assert(
        fc.property(v1Drawing({ tool, maxAnchors: 6 }), (drawing) => {
          expect(drawing.tool).toBe(tool);
          const rule = V1_ANCHOR_RULES[tool];
          expect(drawing.anchors.length).toBeGreaterThanOrEqual(rule.min);
          expect(drawing.anchors.length).toBeLessThanOrEqual(Math.max(rule.min, 6));
        }),
        { numRuns: 20 },
      );
    }
  });

  it('drawing commands and batches parse unchanged', () => {
    fc.assert(fc.property(drawingCommand(), (command) => parsesUnchanged(DrawingCommand, command)));
    fc.assert(
      fc.property(drawingCommandBatch(), (batch) => parsesUnchanged(DrawingCommandBatch, batch)),
      { numRuns: 50 },
    );
  });

  it('drawing commands cover every kind', () => {
    const kinds = new Set(fc.sample(drawingCommand(), 500).map((command) => command.kind));
    expect([...kinds].sort()).toEqual(
      [
        'create',
        'delete',
        'delete_all',
        'duplicate',
        'hide',
        'lock',
        'reorder',
        'restyle',
        'retext',
        'set_anchors',
        'set_visibility',
      ].sort(),
    );
  });
});
