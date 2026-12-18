import { PineRuntimeError } from 'pinets';
import { describe, expect, it } from 'vitest';
import { deadlineDiagnostic, MAX_LOOPS, RUN_LIMITS, scriptFault, serialized } from './deadline.ts';
import { DrawingLimitExceeded } from './hook.ts';

const LONG = 60_000;

describe('serialized (§4.i)', () => {
  it('pins Date.now to the run clock and puts it back, even when the run throws', async () => {
    const before = Date.now;
    const seen = await serialized(1_234, LONG, async () => Date.now());
    expect(seen).toBe(1_234);
    expect(Date.now).toBe(before);
    await expect(
      serialized(5, LONG, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(Date.now).toBe(before);
  });

  it('reads whole milliseconds when the run’s time carries a fraction', async () => {
    expect(await serialized(1_234.5, LONG, async () => Date.now())).toBe(1_234);
  });

  it('moves the clock to nowMs + deadlineMs once deadlineMs of real time pass', async () => {
    const read = await serialized(1_000, 2, async () => {
      const first = Date.now();
      const start = performance.now();
      let later = first;
      while (later === first && performance.now() - start < 5_000) later = Date.now();
      return { first, later };
    });
    // PineTS's deadline was set on this clock as 1_000 + 2: it has passed.
    expect(read).toEqual({ first: 1_000, later: 1_002 });
  });

  it('runs one at a time, in the order asked, a failure not stopping the next', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = serialized(1, LONG, async () => {
      order.push('first starts');
      await gate;
      order.push(`first ends at ${Date.now()}`);
    });
    const second = serialized(2, LONG, async () => {
      order.push(`second at ${Date.now()}`);
      throw new Error('second fails');
    });
    const third = serialized(3, LONG, async () => {
      order.push(`third at ${Date.now()}`);
    });
    await Promise.resolve();
    expect(order).toEqual(['first starts']);
    release();
    await first;
    await expect(second).rejects.toThrow('second fails');
    await third;
    expect(order).toEqual(['first starts', 'first ends at 1', 'second at 2', 'third at 3']);
  });
});

describe('the run’s limits (§4.i)', () => {
  it('are the ones docs/pine-ts.md §i gives, sized for the corpus on 100,000 bars', () => {
    expect(MAX_LOOPS).toBe(100_000_000);
    expect(RUN_LIMITS).toEqual({
      maxBars: 500_000,
      maxFunctionCalls: 2_500_000,
      maxMemoryBytes: 536_870_912,
      maxProviderCalls: 100_000,
      maxProviderRawBars: 2_500_000,
    });
  });
});

describe('scriptFault (§4.i)', () => {
  it('answers PineTS’s deadline as a deadline', () => {
    const late = new PineRuntimeError(
      'Script execution deadline exceeded.',
      'execution.deadline',
      'DEADLINE_EXCEEDED',
    );
    expect(scriptFault(late, 4)).toEqual({ kind: 'deadline' });
    expect(deadlineDiagnostic()).toMatchObject({ code: 'PINE8007', category: 'cancellation' });
  });

  it('answers a limit of the run’s budget with PINE5102 and the bar', () => {
    const limit = new PineRuntimeError(
      'Script execution budget exceeded: memory bytes.',
      'array.new',
      'RESOURCE_LIMIT',
    );
    expect(scriptFault(limit, 12)).toMatchObject({
      kind: 'error',
      diagnostic: {
        code: 'PINE5102',
        category: 'runtime',
        message: 'Bar 12: Script execution budget exceeded: memory bytes.',
      },
    });
  });

  it('answers another PineTS runtime error with PINE5101, the bar and the method', () => {
    const error = new PineRuntimeError('Index 5 is out of bounds.', 'array.get');
    expect(scriptFault(error, 3)).toMatchObject({
      kind: 'error',
      diagnostic: { code: 'PINE5101', message: 'Bar 3: Index 5 is out of bounds. (in array.get)' },
    });
    expect(scriptFault(new PineRuntimeError('Stopped.'), 3)).toMatchObject({
      diagnostic: { code: 'PINE5101', message: 'Bar 3: Stopped.' },
    });
  });

  it('answers the drawing limit with its own code and message', () => {
    const fault = new DrawingLimitExceeded({
      kind: 'too_many_drawings',
      code: 'PINE5101',
      message: 'The script made more than 1,048,575 drawings of one kind on one bar.',
    });
    expect(scriptFault(fault, 9)).toEqual({
      kind: 'error',
      diagnostic: {
        code: 'PINE5101',
        severity: 'error',
        category: 'runtime',
        message: 'The script made more than 1,048,575 drawings of one kind on one bar.',
        range: { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } },
      },
    });
  });

  it('answers any other exception with PINE5103 and the bar', () => {
    expect(scriptFault(new TypeError('x is not a function'), 7)).toMatchObject({
      kind: 'error',
      diagnostic: { code: 'PINE5103', category: 'runtime', message: 'Bar 7: x is not a function' },
    });
    expect(scriptFault('plain', 0)).toMatchObject({
      diagnostic: { code: 'PINE5103', message: 'Bar 0: plain' },
    });
  });
});
