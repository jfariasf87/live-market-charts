import { describe, expect, it } from 'vitest';
import { compareLanes, LANES, type Lane } from './lanes.ts';

describe('lanes', () => {
  it('are interactive, then alerts, then background', () => {
    expect(LANES).toEqual(['interactive', 'alerts', 'background']);
  });

  it('order waiting requests by lane, keeping arrival order within one', () => {
    const waiting: { lane: Lane; arrived: number }[] = [
      { lane: 'background', arrived: 1 },
      { lane: 'alerts', arrived: 2 },
      { lane: 'interactive', arrived: 3 },
      { lane: 'background', arrived: 4 },
      { lane: 'interactive', arrived: 5 },
      { lane: 'alerts', arrived: 6 },
    ];
    const served = waiting.toSorted((a, b) => compareLanes(a.lane, b.lane));
    expect(served.map(({ lane, arrived }) => `${lane}#${arrived}`)).toEqual([
      'interactive#3',
      'interactive#5',
      'alerts#2',
      'alerts#6',
      'background#1',
      'background#4',
    ]);
  });

  it('never put a lane ahead of itself, and rank every pair one way', () => {
    for (const a of LANES) {
      expect(compareLanes(a, a)).toBe(0);
      for (const b of LANES) {
        expect(Math.sign(compareLanes(a, b)) + Math.sign(compareLanes(b, a))).toBe(0);
        expect(compareLanes(a, b) < 0).toBe(LANES.indexOf(a) < LANES.indexOf(b));
      }
    }
  });
});
