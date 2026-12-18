// Rate limiter tests with an injected fake clock (ManualClock): lane priority, FIFO fairness
// within a lane, abort while queued, and token-bucket burst and refill.
import { describe, expect, it } from 'vitest';
import { ManualClock } from './clock.ts';
import { createRateLimiter, createSpacingLimiter, createTokenBucketLimiter } from './rate-limit.ts';

describe('SpacingLimiter', () => {
  it('serves queued lanes in priority order: interactive, then alerts, then background', async () => {
    const clock = new ManualClock(0);
    const limiter = createSpacingLimiter(1_000, clock);
    const order: string[] = [];

    // First call takes slot at t = 0; subsequent callers queue until t = 1000, 2000, 3000.
    await limiter.acquire('background');
    order.push(`first@${clock.now()}`);

    const pBg = limiter.acquire('background').then(() => order.push(`background@${clock.now()}`));
    const pAl = limiter.acquire('alerts').then(() => order.push(`alerts@${clock.now()}`));
    const pIn = limiter.acquire('interactive').then(() => order.push(`interactive@${clock.now()}`));

    expect(limiter.pending).toBe(3);
    await clock.advance(3_000);
    await Promise.all([pBg, pAl, pIn]);

    expect(order).toEqual(['first@0', 'interactive@1000', 'alerts@2000', 'background@3000']);
    expect(limiter.pending).toBe(0);
  });

  it('is FIFO fair within each lane', async () => {
    const clock = new ManualClock(0);
    const limiter = createSpacingLimiter(500, clock);
    const order: string[] = [];

    await limiter.acquire('interactive');

    const tasks = [
      limiter.acquire('alerts').then(() => order.push('alerts-1')),
      limiter.acquire('background').then(() => order.push('bg-1')),
      limiter.acquire('alerts').then(() => order.push('alerts-2')),
      limiter.acquire('interactive').then(() => order.push('int-1')),
      limiter.acquire('background').then(() => order.push('bg-2')),
      limiter.acquire('interactive').then(() => order.push('int-2')),
    ];

    await clock.advance(3_000);
    await Promise.all(tasks);

    expect(order).toEqual(['int-1', 'int-2', 'alerts-1', 'alerts-2', 'bg-1', 'bg-2']);
  });

  it('removes a queued waiter on abort without consuming a slot or leaking timers', async () => {
    const clock = new ManualClock(0);
    const limiter = createSpacingLimiter(1_000, clock);
    const order: string[] = [];

    await limiter.acquire('interactive');

    const abortA = new AbortController();
    const pA = limiter.acquire('interactive', abortA.signal);
    const pB = limiter.acquire('background').then(() => order.push(`bg@${clock.now()}`));

    await clock.advance(500);
    const reason = new Error('cancelled while queued');
    abortA.abort(reason);
    await expect(pA).rejects.toBe(reason);
    expect(limiter.pending).toBe(1);

    // At t = 1000, pB gets the slot that pA would have taken (no slot wasted on pA).
    await clock.advance(500);
    await pB;
    expect(order).toEqual(['bg@1000']);
    expect(clock.pending).toBe(0);

    // Aborting the sole queued waiter cancels the wakeup timer cleanly.
    const abortSole = new AbortController();
    const pSole = limiter.acquire('background', abortSole.signal);
    expect(clock.pending).toBe(1);
    abortSole.abort(new Error('gone'));
    await expect(pSole).rejects.toThrow('gone');
    expect(limiter.pending).toBe(0);
    expect(clock.pending).toBe(0);
  });

  it('rejects immediately on an already-aborted signal without consuming a slot', async () => {
    const clock = new ManualClock(0);
    const limiter = createSpacingLimiter(1_000, clock);
    const controller = new AbortController();
    controller.abort(new Error('pre-aborted'));

    await expect(limiter.acquire('interactive', controller.signal)).rejects.toThrow('pre-aborted');

    // The slot at t = 0 is still free!
    let acquiredAt = -1;
    await limiter.acquire('background').then(() => {
      acquiredAt = clock.now();
    });
    expect(acquiredAt).toBe(0);
  });

  it('grants an immediate slot after an idle period exceeding gapMs', async () => {
    const clock = new ManualClock(10_000);
    const limiter = createSpacingLimiter(2_200, clock);
    await limiter.acquire('interactive');
    await clock.advance(5_000);

    let acquiredAt = -1;
    await limiter.acquire('background').then(() => {
      acquiredAt = clock.now();
    });
    expect(acquiredAt).toBe(15_000);
  });
});

describe('TokenBucketLimiter', () => {
  it('allows an initial burst up to capacity and refills one token per refillMs, capped at capacity', async () => {
    const clock = new ManualClock(0);
    const limiter = createTokenBucketLimiter(3, 1_000, clock);
    const times: number[] = [];

    // Burst of 3 succeeds immediately at t = 0.
    await limiter.acquire('background');
    times.push(clock.now());
    await limiter.acquire('background');
    times.push(clock.now());
    await limiter.acquire('background');
    times.push(clock.now());
    expect(times).toEqual([0, 0, 0]);

    // 4th and 5th queue and fire at t = 1000 and t = 2000.
    const p4 = limiter.acquire('background').then(() => times.push(clock.now()));
    const p5 = limiter.acquire('background').then(() => times.push(clock.now()));
    expect(limiter.pending).toBe(2);

    await clock.advance(999);
    expect(times).toEqual([0, 0, 0]);
    await clock.advance(1);
    await p4;
    expect(times).toEqual([0, 0, 0, 1_000]);

    await clock.advance(1_000);
    await p5;
    expect(times).toEqual([0, 0, 0, 1_000, 2_000]);

    // After a long idle period (10 s), bucket refills to capacity (3), never higher.
    await clock.advance(10_000);
    const burstTimes: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      await limiter.acquire('interactive');
      burstTimes.push(clock.now());
    }
    const pExtra = limiter.acquire('interactive').then(() => burstTimes.push(clock.now()));
    expect(burstTimes).toEqual([12_000, 12_000, 12_000]);
    await clock.advance(1_000);
    await pExtra;
    expect(burstTimes).toEqual([12_000, 12_000, 12_000, 13_000]);
  });

  it('serves queued token-bucket waiters by lane priority and FIFO within a lane', async () => {
    const clock = new ManualClock(0);
    const limiter = createRateLimiter({ kind: 'token-bucket', capacity: 2, refillMs: 500 }, clock);
    const order: string[] = [];

    // Drain burst capacity.
    await limiter.acquire('background');
    await limiter.acquire('background');

    const tasks = [
      limiter.acquire('background').then(() => order.push(`bg-1@${clock.now()}`)),
      limiter.acquire('alerts').then(() => order.push(`alerts-1@${clock.now()}`)),
      limiter.acquire('background').then(() => order.push(`bg-2@${clock.now()}`)),
      limiter.acquire('interactive').then(() => order.push(`int-1@${clock.now()}`)),
      limiter.acquire('alerts').then(() => order.push(`alerts-2@${clock.now()}`)),
      limiter.acquire('interactive').then(() => order.push(`int-2@${clock.now()}`)),
    ];

    await clock.advance(3_000);
    await Promise.all(tasks);

    expect(order).toEqual([
      'int-1@500',
      'int-2@1000',
      'alerts-1@1500',
      'alerts-2@2000',
      'bg-1@2500',
      'bg-2@3000',
    ]);
  });

  it('aborts a queued token-bucket waiter without wasting a refilled token', async () => {
    const clock = new ManualClock(0);
    const limiter = createTokenBucketLimiter(1, 1_000, clock);
    await limiter.acquire('interactive');

    const abort1 = new AbortController();
    const p1 = limiter.acquire('interactive', abort1.signal);
    const resolvedAt: number[] = [];
    const p2 = limiter.acquire('background').then(() => resolvedAt.push(clock.now()));

    await clock.advance(400);
    abort1.abort(new Error('drop'));
    await expect(p1).rejects.toThrow('drop');

    await clock.advance(600);
    await p2;
    expect(resolvedAt).toEqual([1_000]);
    expect(clock.pending).toBe(0);
  });

  it('preserves partial refill progress across spaced calls inside the burst', async () => {
    const clock = new ManualClock(0);
    const limiter = createTokenBucketLimiter(2, 1_000, clock);

    // Take 1st token at t = 0 (starts refill clock at t = 0).
    await limiter.acquire('interactive');
    // Take 2nd token at t = 600 (bucket now empty; 400 ms remaining until next refill at t = 1000).
    await clock.advance(600);
    await limiter.acquire('interactive');

    let thirdAt = -1;
    const p3 = limiter.acquire('interactive').then(() => {
      thirdAt = clock.now();
    });
    await clock.advance(400);
    await p3;
    expect(thirdAt).toBe(1_000);
  });
});
