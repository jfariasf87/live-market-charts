import { describe, expect, it } from 'vitest';
import { type DisplayEntry, displayListText, normalizeDisplayList } from './index.ts';

const set = (prop: string, value: unknown): DisplayEntry => ({ op: 'set', prop, value });
const call = (op: string, ...args: unknown[]): DisplayEntry => ({ op, args });

describe('normalizeDisplayList', () => {
  it('drops text measurements and sets that change nothing', () => {
    const list = [
      set('fillStyle', '#000000'),
      call('measureText', 'Hello'),
      set('fillStyle', '#ff0000'),
      set('fillStyle', '#ff0000'),
      call('fillRect', 0, 0, 10, 10),
    ];
    expect(normalizeDisplayList(list)).toEqual([
      set('fillStyle', '#ff0000'),
      call('fillRect', 0, 0, 10, 10),
    ]);
  });

  it('follows save and restore', () => {
    const list = [
      call('save'),
      set('lineWidth', 2),
      call('restore'),
      set('lineWidth', 1),
      set('lineWidth', 2),
      call('save'),
      set('lineWidth', 2),
      call('restore'),
    ];
    expect(normalizeDisplayList(list)).toEqual([
      call('save'),
      set('lineWidth', 2),
      call('restore'),
      set('lineWidth', 2),
      call('save'),
      call('restore'),
    ]);
  });

  it('compares gradients as values', () => {
    const gradient = { linearGradient: [0, 0, 0, 10], stops: [[0, '#fff']] };
    const list = [set('fillStyle', gradient), set('fillStyle', { ...gradient })];
    expect(normalizeDisplayList(list)).toEqual([set('fillStyle', gradient)]);
  });

  it('keeps what it is told to keep, and rounds when asked', () => {
    const list = [call('measureText', 'a'), set('globalAlpha', 1), call('moveTo', 0.123, -0.0004)];
    expect(
      normalizeDisplayList(list, { dropMeasureText: false, dropRedundantSets: false }),
    ).toEqual(list);
    expect(normalizeDisplayList(list, { decimals: 2 })).toEqual([call('moveTo', 0.12, 0)]);
    expect(normalizeDisplayList([set('lineWidth', 1.005)], { decimals: 1 })).toEqual([
      set('lineWidth', 1),
    ]);
  });
});

describe('displayListText', () => {
  it('writes one entry a line', () => {
    expect(
      displayListText([
        set('fillStyle', '#26a69a'),
        call('fillRect', 0, 0, 10, 4.5),
        call('fillText', 'Close', 2, 'NaN'),
        call('beginPath'),
      ]),
    ).toBe(
      [
        'fillStyle = "#26a69a"',
        'fillRect(0, 0, 10, 4.5)',
        'fillText("Close", 2, "NaN")',
        'beginPath()',
      ].join('\n'),
    );
  });
});
