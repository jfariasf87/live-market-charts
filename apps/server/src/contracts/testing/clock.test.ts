import { describe, expect, it } from 'vitest';
import type { Clock } from '../clock.ts';
import { ManualClock } from './clock.ts';

describe('ManualClock', () => {
  it('meets Clock and stands still until moved', async () => {
    const manual = new ManualClock(1_000);
    const clock: Clock = manual;
    expect(clock.now()).toBe(1_000);
    const fired: number[] = [];
    clock.after(0, () => fired.push(clock.now()));
    expect(fired).toEqual([]);
    await manual.advance(0);
    expect(fired).toEqual([1_000]);
    await manual.advance(250);
    expect(clock.now()).toBe(1_250);
  });

  it('never runs a callback before its time', async () => {
    const clock = new ManualClock(1_000);
    const fired: number[] = [];
    clock.after(100, () => fired.push(clock.now()));
    await clock.advance(99);
    expect(fired).toEqual([]);
    await clock.advance(1);
    expect(fired).toEqual([1_100]);
  });

  it('runs what falls due in time order, ties in the order scheduled', async () => {
    const clock = new ManualClock();
    const fired: string[] = [];
    clock.after(30, () => fired.push(`c@${clock.now()}`));
    clock.after(10, () => fired.push(`a@${clock.now()}`));
    clock.after(10, () => fired.push(`b@${clock.now()}`));
    clock.after(-5, () => fired.push(`now@${clock.now()}`));
    clock.after(31, () => fired.push('late'));
    await clock.advance(30);
    expect(fired).toEqual(['now@0', 'a@10', 'b@10', 'c@30']);
    expect(clock.pending).toBe(1);
  });

  it('repeats until cancelled, and a cancelled timer never runs', async () => {
    const clock = new ManualClock();
    const ticks: number[] = [];
    const tick = clock.every(100, () => ticks.push(clock.now()));
    const never = clock.after(50, () => ticks.push(-1));
    never.cancel();
    never.cancel();
    await clock.advance(350);
    expect(ticks).toEqual([100, 200, 300]);
    tick.cancel();
    await clock.advance(1_000);
    expect(ticks).toEqual([100, 200, 300]);
    expect(clock.pending).toBe(0);
    const fast: number[] = [];
    clock.every(0, () => fast.push(clock.now()));
    await clock.advance(3);
    expect(fast).toEqual([1_351, 1_352, 1_353]);
  });

  it('follows a loop that sleeps again within one advance', async () => {
    const clock = new ManualClock();
    const woke: number[] = [];
    const loop = async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await clock.sleep(1_000 * 2 ** attempt);
        woke.push(clock.now());
      }
    };
    const done = loop();
    await clock.advance(20_000);
    await done;
    expect(woke).toEqual([1_000, 3_000, 7_000, 15_000]);
    expect(clock.now()).toBe(20_000);
  });

  it('rejects a sleep with the reason it was aborted for, at once when already aborted', async () => {
    const clock = new ManualClock();
    const aborted = new AbortController();
    aborted.abort(new Error('stopped'));
    await expect(clock.sleep(1_000, aborted.signal)).rejects.toThrow('stopped');
    const later = new AbortController();
    const sleeping = clock.sleep(1_000, later.signal);
    later.abort(new Error('shutdown'));
    await expect(sleeping).rejects.toThrow('shutdown');
    expect(clock.pending).toBe(0);
    const resolved = new AbortController();
    const wake = clock.sleep(10, resolved.signal);
    await clock.advance(10);
    await expect(wake).resolves.toBeUndefined();
    resolved.abort(new Error('too late'));
  });
});
