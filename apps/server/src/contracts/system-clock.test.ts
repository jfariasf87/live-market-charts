// The real clock, on Node's timers with short delays (moved here from the online server, OL-1).
import { describe, expect, it } from 'vitest';
import { createSystemClock } from './system-clock.ts';

describe('system clock', () => {
  it('reads the time and calls a callback once after its delay, unless cancelled', async () => {
    const clock = createSystemClock();
    const before = Date.now();
    expect(clock.now()).toBeGreaterThanOrEqual(before);
    const fired: string[] = [];
    clock.after(5, () => fired.push('kept'));
    clock.after(5, () => fired.push('cancelled')).cancel();
    clock.after(-10, () => fired.push('at once'));
    await clock.sleep(30);
    expect(fired.sort()).toEqual(['at once', 'kept']);
  });

  it('repeats until cancelled', async () => {
    const clock = createSystemClock();
    let ticks = 0;
    const timer = clock.every(5, () => {
      ticks += 1;
      if (ticks === 3) timer.cancel();
    });
    await clock.sleep(80);
    expect(ticks).toBe(3);
  });

  it('ends a sleep when its signal aborts, at once when it already has', async () => {
    const clock = createSystemClock();
    const controller = new AbortController();
    const sleeping = clock.sleep(10_000, controller.signal);
    controller.abort(new Error('stop'));
    await expect(sleeping).rejects.toThrow('stop');
    await expect(clock.sleep(10, controller.signal)).rejects.toThrow('stop');
  });
});
