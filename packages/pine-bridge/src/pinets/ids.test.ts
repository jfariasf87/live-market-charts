import { syntheticBars } from '@md/testkit/candles';
import type { Context } from 'pinets';
import { describe, expect, it } from 'vitest';
import {
  beginBar,
  createDrawingIds,
  DRAWING_ID_BAR_STRIDE,
  drawingId,
  endBar,
  MAX_DRAWINGS_PER_BAR,
} from './ids.ts';
import { runWithHook } from './test/runner.ts';

function fakeContext(idx: number, helpers: readonly Record<string, unknown>[]): Context {
  return { idx, _drawingHelpers: helpers } as unknown as Context;
}

describe('drawing ids (ids.ts)', () => {
  it('reproduces §4.e example: two labels on bar 151 get 158,334,976 and 158,334,977', () => {
    const state = createDrawingIds();
    beginBar(state, 151);
    const result = endBar(
      state,
      fakeContext(151, [
        {
          _labels: [
            { id: 173, _createdAtBar: 0 },
            { id: 500, _createdAtBar: 151 },
            { id: 501, _createdAtBar: 151 },
          ],
        },
      ]),
    );
    expect(result).toEqual({ ok: true });
    expect(drawingId(state, 'label', 500)).toBe(158_334_976);
    expect(drawingId(state, 'label', 501)).toBe(158_334_977);
    expect(drawingId(state, 'label', 173)).toBeNull();
  });

  it('reads the drawings of a PineTS 0.14.0 store (`values()`) as it reads an array', () => {
    const state = createDrawingIds();
    beginBar(state, 151);
    const store = {
      values: () => [
        { id: 173, _createdAtBar: 0 },
        { id: 500, _createdAtBar: 151 },
        { id: 501, _createdAtBar: 151 },
      ],
    };
    // A store whose values() is no array (an array-like here) holds nothing the hook can read.
    const notDrawings = { values: () => ({ length: 1, 0: { id: 9, _createdAtBar: 151 } }) };
    const result = endBar(
      state,
      fakeContext(151, [{ _labels: store, _lines: notDrawings, _boxes: 7 }]),
    );
    expect(result).toEqual({ ok: true });
    expect(drawingId(state, 'label', 500)).toBe(158_334_976);
    expect(drawingId(state, 'label', 501)).toBe(158_334_977);
    expect(drawingId(state, 'label', 173)).toBeNull();
    expect(state.ids.line.size + state.ids.box.size).toBe(0);
  });

  it('produces identical ids when the same bar runs again via beginBar (updateTail)', () => {
    const state = createDrawingIds();

    // Bar 0 creates a persistent label.
    beginBar(state, 0);
    expect(endBar(state, fakeContext(0, [{ _labels: [{ id: 10, _createdAtBar: 0 }] }]))).toEqual({
      ok: true,
    });
    expect(drawingId(state, 'label', 10)).toBe(0);

    // First tick of bar 151 creates two labels with PineTS ids 20 and 21.
    beginBar(state, 151);
    expect(
      endBar(
        state,
        fakeContext(151, [
          {
            _labels: [
              { id: 10, _createdAtBar: 0 },
              { id: 20, _createdAtBar: 151 },
              { id: 21, _createdAtBar: 151 },
            ],
          },
        ]),
      ),
    ).toEqual({ ok: true });
    expect(drawingId(state, 'label', 20)).toBe(158_334_976);
    expect(drawingId(state, 'label', 21)).toBe(158_334_977);

    // Second tick of bar 151 rolls back 20/21 and creates new PineTS ids 42/43.
    beginBar(state, 151);
    expect(
      endBar(
        state,
        fakeContext(151, [
          {
            _labels: [
              { id: 10, _createdAtBar: 0 },
              { id: 42, _createdAtBar: 151 },
              { id: 43, _createdAtBar: 151 },
            ],
          },
        ]),
      ),
    ).toEqual({ ok: true });
    expect(drawingId(state, 'label', 10)).toBe(0);
    expect(drawingId(state, 'label', 42)).toBe(158_334_976);
    expect(drawingId(state, 'label', 43)).toBe(158_334_977);
    // Rolled-back PineTS ids from the previous tick of bar 151 are cleared.
    expect(drawingId(state, 'label', 20)).toBeNull();
    expect(drawingId(state, 'label', 21)).toBeNull();
  });

  it('still counts objects deleted during the bar', () => {
    const state = createDrawingIds();
    beginBar(state, 5);
    const result = endBar(
      state,
      fakeContext(5, [
        {
          _lines: [
            { id: 1, _createdAtBar: 5, _deleted: true },
            { id: 2, _createdAtBar: 5, _deleted: false },
            { id: 3, _createdAtBar: 5, _deleted: true },
            { id: 4, _createdAtBar: 5, _deleted: false },
          ],
        },
      ]),
    );
    expect(result).toEqual({ ok: true });
    expect(drawingId(state, 'line', 1)).toBe(5 * DRAWING_ID_BAR_STRIDE + 0);
    expect(drawingId(state, 'line', 2)).toBe(5 * DRAWING_ID_BAR_STRIDE + 1);
    expect(drawingId(state, 'line', 3)).toBe(5 * DRAWING_ID_BAR_STRIDE + 2);
    expect(drawingId(state, 'line', 4)).toBe(5 * DRAWING_ID_BAR_STRIDE + 3);
  });

  it('numbers tables on the bar first seen and keeps their id on subsequent bars', () => {
    const state = createDrawingIds();

    beginBar(state, 0);
    expect(endBar(state, fakeContext(0, [{ _tables: [] }]))).toEqual({ ok: true });

    beginBar(state, 3);
    expect(endBar(state, fakeContext(3, [{ _tables: [{ id: 99 }] }]))).toEqual({ ok: true });
    expect(drawingId(state, 'table', 99)).toBe(3 * DRAWING_ID_BAR_STRIDE);

    // On bar 4, table 99 is still present and a second table 100 appears.
    beginBar(state, 4);
    expect(endBar(state, fakeContext(4, [{ _tables: [{ id: 99 }, { id: 100 }] }]))).toEqual({
      ok: true,
    });
    expect(drawingId(state, 'table', 99)).toBe(3 * DRAWING_ID_BAR_STRIDE);
    expect(drawingId(state, 'table', 100)).toBe(4 * DRAWING_ID_BAR_STRIDE);
  });

  it('numbers all six drawing kinds independently on the same bar', () => {
    const state = createDrawingIds();
    beginBar(state, 10);
    const result = endBar(
      state,
      fakeContext(10, [
        { _labels: [{ id: 1, _createdAtBar: 10 }] },
        { _lines: [{ id: 1, _createdAtBar: 10 }] },
        { _boxes: [{ id: 1, _createdAtBar: 10 }] },
        { _linefills: [{ id: 1, _createdAtBar: 10 }] },
        { _polylines: [{ id: 1, _createdAtBar: 10 }] },
        { _tables: [{ id: 1 }] },
      ]),
    );
    expect(result).toEqual({ ok: true });
    const base = 10 * DRAWING_ID_BAR_STRIDE;
    expect(drawingId(state, 'label', 1)).toBe(base);
    expect(drawingId(state, 'line', 1)).toBe(base);
    expect(drawingId(state, 'box', 1)).toBe(base);
    expect(drawingId(state, 'linefill', 1)).toBe(base);
    expect(drawingId(state, 'polyline', 1)).toBe(base);
    expect(drawingId(state, 'table', 1)).toBe(base);
    expect(drawingId(state, 'label', 999)).toBeNull();
  });

  it('allows 1,048,575 objects of one kind on a bar and returns PINE5101 past 1,048,575', () => {
    const state = createDrawingIds();
    beginBar(state, 2);
    // Simulate 1,048,574 objects already counted on bar 2, then add the 1,048,575th (succeeds).
    state.made.box.set(2, MAX_DRAWINGS_PER_BAR - 1);
    const atLimit = endBar(state, fakeContext(2, [{ _boxes: [{ id: 700, _createdAtBar: 2 }] }]));
    expect(atLimit).toEqual({ ok: true });
    expect(drawingId(state, 'box', 700)).toBe(2 * DRAWING_ID_BAR_STRIDE + MAX_DRAWINGS_PER_BAR - 1);

    // One more box on the same bar crosses 1,048,575 and stops with PINE5101.
    const pastLimit = endBar(
      state,
      fakeContext(2, [
        {
          _boxes: [
            { id: 700, _createdAtBar: 2 },
            { id: 701, _createdAtBar: 2 },
          ],
        },
      ]),
    );
    expect(pastLimit).toEqual({
      ok: false,
      fault: {
        kind: 'too_many_drawings',
        code: 'PINE5101',
        message: 'The script made more than 1,048,575 drawings of one kind on one bar.',
      },
    });
    expect(drawingId(state, 'box', 701)).toBeNull();
  });

  it('drives real PineTS: fresh runs and updateTail ticks assign identical bar-151 label ids', async () => {
    const source = [
      '//@version=6',
      'indicator("Id stability", overlay = true)',
      'if bar_index == 151',
      '    label.new(bar_index, high, "First")',
      '    label.new(bar_index, low, "Second")',
    ].join('\n');

    const bars = syntheticBars(152, { spacingMs: 3_600_000 });
    const nowMs = bars[151]?.closeTime ?? 0;

    // Two separate fresh runs get different PineTS internal ids, but identical mapped ids.
    const runA = await runWithHook(source, bars, nowMs);
    const runB = await runWithHook(source, bars, nowMs);

    const labelsA = (runA.ctx.plots.__labels__?.data?.[0]?.value ?? []) as { id: number }[];
    const labelsB = (runB.ctx.plots.__labels__?.data?.[0]?.value ?? []) as { id: number }[];
    expect(labelsA).toHaveLength(2);
    expect(labelsB).toHaveLength(2);
    expect(labelsA[0]?.id).not.toBe(labelsB[0]?.id);

    expect(drawingId(runA.ids, 'label', labelsA[0]?.id ?? -1)).toBe(158_334_976);
    expect(drawingId(runA.ids, 'label', labelsA[1]?.id ?? -1)).toBe(158_334_977);
    expect(drawingId(runB.ids, 'label', labelsB[0]?.id ?? -1)).toBe(158_334_976);
    expect(drawingId(runB.ids, 'label', labelsB[1]?.id ?? -1)).toBe(158_334_977);

    // Tick bar 151 via updateTail on runA and verify ids stay 158,334,976 and 158,334,977.
    const lastBar = runA.provider.bars[151];
    if (lastBar !== undefined) {
      runA.provider.bars[151] = { ...lastBar, close: lastBar.close + 1, high: lastBar.high + 1 };
    }
    await runA.pine.updateTail(runA.ctx);
    const labelsAfterTick = (runA.ctx.plots.__labels__?.data?.[0]?.value ?? []) as { id: number }[];
    expect(labelsAfterTick).toHaveLength(2);
    expect(labelsAfterTick[0]?.id).not.toBe(labelsA[0]?.id);
    expect(drawingId(runA.ids, 'label', labelsAfterTick[0]?.id ?? -1)).toBe(158_334_976);
    expect(drawingId(runA.ids, 'label', labelsAfterTick[1]?.id ?? -1)).toBe(158_334_977);
  });
});
