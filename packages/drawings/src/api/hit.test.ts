import { describe, expect, it } from 'vitest';
import {
  BOX_HANDLES,
  HANDLE_RADIUS,
  HANDLE_REACH,
  type Handle,
  HIT_TOLERANCE,
  handleAt,
  handleReach,
  strokeTolerance,
} from './hit.ts';

const handle = (index: number, x: number, y: number): Handle => ({
  part: { kind: 'anchor', index },
  x,
  y,
  control: false,
});

describe('handles', () => {
  it('reach 20 px on a coarse pointer and the drawn radius plus 3 px on a fine one', () => {
    expect(HANDLE_RADIUS).toBe(4.5);
    expect(handleReach(false)).toBe(7.5);
    expect(handleReach(true)).toBe(20);
    expect(HANDLE_REACH).toEqual({ fine: 7.5, coarse: 20 });
  });

  it('take the nearest handle within reach, the first of two as near', () => {
    const handles = [handle(0, 0, 0), handle(1, 10, 0), handle(2, 4, 3)];
    expect(handleAt(handles, { x: 9, y: 0 }, 7.5)?.part).toEqual({ kind: 'anchor', index: 1 });
    expect(handleAt(handles, { x: 2, y: 1.5 }, 7.5)?.part).toEqual({ kind: 'anchor', index: 0 });
    expect(handleAt(handles, { x: 5, y: 0 }, 7.5)?.part).toEqual({ kind: 'anchor', index: 2 });
    expect(handleAt([handle(0, 0, 0), handle(1, 0, 0)], { x: 1, y: 0 }, 7.5)?.part).toEqual({
      kind: 'anchor',
      index: 0,
    });
  });

  it('take a handle at exactly its reach, and none beyond it', () => {
    expect(handleAt([handle(0, 0, 0)], { x: 20, y: 0 }, handleReach(true))).not.toBeNull();
    expect(handleAt([handle(0, 0, 0)], { x: 20, y: 0 }, handleReach(false))).toBeNull();
    expect(handleAt([], { x: 0, y: 0 }, 20)).toBeNull();
    expect(handleAt([handle(0, Number.NaN, 0)], { x: 0, y: 0 }, 20)).toBeNull();
  });

  it('list a box’s eight handles clockwise from the top-left', () => {
    expect(BOX_HANDLES).toEqual([
      'top_left',
      'top',
      'top_right',
      'right',
      'bottom_right',
      'bottom',
      'bottom_left',
      'left',
    ]);
  });
});

describe('strokeTolerance', () => {
  it('adds half the stroke to the pointer’s tolerance', () => {
    expect(HIT_TOLERANCE).toEqual({ fine: 6, coarse: 20 });
    expect(strokeTolerance(false, 2)).toBe(7);
    expect(strokeTolerance(true, 2)).toBe(21);
  });
});
