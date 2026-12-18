import { describe, expect, it } from 'vitest';
import {
  CONTROL_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  type Named,
  type Pool,
  runMutants,
  TIMEOUT_FACTOR,
  type TimedRun,
  verdictLine,
} from './pool.ts';
import type { Failure, Verdict } from './verdict.ts';

const QUICK: Failure = { where: 'a.test.ts > adds', why: 'expected 1 to be 2', ms: 4 };
const WAITED: Failure = { where: 'page.test.tsx > shows', why: 'expected null', ms: 1300 };
const OUT_OF_TIME: Failure = {
  where: 'page.test.tsx > loads',
  why: 'Test timed out in 5000ms.',
  ms: 5003,
};

/** A run that ended with these failures; with none, every test passed. */
function ended(failed: readonly Failure[] = [], ms = 500): TimedRun {
  const outcome = {
    files: 2,
    failures: failed.length,
    failed,
    passed: {},
    applied: 1,
    problem: null,
  };
  return { outcome, timedOut: false, output: '', ms };
}

/** A clean run that passed, each test in the time given. */
function passed(times: Record<string, number> = {}, ms = 1000): TimedRun {
  const outcome = { files: 2, failures: 0, failed: [], passed: times, applied: 0, problem: null };
  return { outcome, timedOut: false, output: '', ms };
}

const HUNG: TimedRun = { outcome: null, timedOut: true, output: '', ms: 120_000 };

function mutants(...names: string[]): Named[] {
  return names.map((name) => ({ name, mutant: { file: name, from: 'x', to: 'y' } }));
}

/**
 * A pool whose runs a test scripts: `answer` is asked for the `nth` run of mutant `who` (`null`:
 * a clean run). Records every run, what was said, what landed, and the most runs in flight.
 */
function scripted(answer: (who: string | null, nth: number, lanes: number) => TimedRun) {
  const runs: { who: string | null; lanes: number; timeoutMs: number }[] = [];
  const said: string[] = [];
  const landed = new Map<string, Verdict>();
  const seen = new Map<string | null, number>();
  let inFlight = 0;
  let most = 0;
  const pool: Pool = {
    run: async (mutant, lanes, timeoutMs) => {
      const who = mutant?.file ?? null;
      const nth = (seen.get(who) ?? 0) + 1;
      seen.set(who, nth);
      runs.push({ who, lanes, timeoutMs });
      inFlight += 1;
      most = Math.max(most, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return answer(who, nth, lanes);
    },
    say: (line) => said.push(line),
    land: (name, verdict) => {
      if (landed.has(name)) throw new Error(`${name} landed twice.`);
      landed.set(name, verdict);
    },
  };
  return { pool, runs, said, landed, most: () => most };
}

describe('a verdict’s line', () => {
  it('names the mutant, the time, what backed it and why, on one line', () => {
    expect(verdictLine('refill', 'caught', 'a.test.ts > adds:\n  expected 1', 1234)).toBe(
      'caught refill (1.2 s): a.test.ts > adds: expected 1',
    );
    expect(verdictLine('refill', 'MISSED', '', 19_100)).toBe('MISSED refill (19.1 s)');
    expect(verdictLine('refill', 'caught', 'why', 800, 'beside a clean run')).toBe(
      'caught refill (0.8 s, beside a clean run): why',
    );
  });
});

describe('the pool', () => {
  it('runs the control as the mutants will run, then lands each verdict that needs nothing', async () => {
    const script = scripted((who) => {
      if (who === 'caught') return ended([QUICK]);
      if (who === 'hung') return HUNG;
      return who === null ? passed() : ended();
    });
    const problem = await runMutants(script.pool, mutants('caught', 'missed', 'hung'), 2);
    expect(problem).toBeNull();
    // Two clean runs side by side, then the three mutants, two at a time.
    expect(script.runs.map((run) => [run.who, run.lanes])).toEqual([
      [null, 2],
      [null, 2],
      ['caught', 2],
      ['missed', 2],
      ['hung', 2],
    ]);
    expect(script.most()).toBe(2);
    expect([...script.landed]).toEqual([
      ['caught', 'caught'],
      ['missed', 'MISSED'],
      ['hung', 'TIMEOUT'],
    ]);
    expect(script.said).toEqual([
      'control passes: 2 test files, 2 runs side by side, 1.0 s; 3 mutants, each 120 s at most',
      'caught caught (0.5 s): a.test.ts > adds: expected 1 to be 2',
      'MISSED missed (0.5 s)',
      'TIMEOUT hung (120.0 s): the run did not end in time',
    ]);
  });

  it('never runs more side by side than there are mutants', async () => {
    const script = scripted((who) => (who === null ? passed() : ended([QUICK])));
    await runMutants(script.pool, mutants('only'), 5);
    expect(script.runs.map((run) => [run.who, run.lanes])).toEqual([
      [null, 1],
      ['only', 1],
    ]);
    expect(script.said[0]).toMatch(/^control passes: 2 test files, one run at a time, /);
  });

  it('gives a mutant ten times the slowest control run, two minutes at least, or the time given', async () => {
    const slow = scripted((who, nth) => (who === null ? passed({}, nth * 20_000) : ended()));
    await runMutants(slow.pool, mutants('a', 'b'), 2);
    expect(slow.runs.map((run) => run.timeoutMs)).toEqual([
      CONTROL_TIMEOUT_MS,
      CONTROL_TIMEOUT_MS,
      TIMEOUT_FACTOR * 40_000,
      TIMEOUT_FACTOR * 40_000,
    ]);
    const quick = scripted((who) => (who === null ? passed() : ended()));
    await runMutants(quick.pool, mutants('a'), 1);
    expect(quick.runs.map((run) => run.timeoutMs)).toEqual([CONTROL_TIMEOUT_MS, MIN_TIMEOUT_MS]);
    const given = scripted((who) => (who === null ? passed() : ended()));
    await runMutants(given.pool, mutants('a'), 1, 30_000);
    expect(given.runs.map((run) => run.timeoutMs)).toEqual([30_000, 30_000]);
  });

  it('judges nothing when the control does not pass, even alone', async () => {
    const script = scripted(() => ended([QUICK]));
    const problem = await runMutants(script.pool, mutants('a', 'b'), 2);
    expect(problem).toBe('1 failing: a.test.ts > adds: expected 1 to be 2');
    // Two side by side, then one alone; no mutant.
    expect(script.runs.map((run) => [run.who, run.lanes])).toEqual([
      [null, 2],
      [null, 2],
      [null, 1],
    ]);
    expect(script.landed.size).toBe(0);
  });

  it('believes a test that ran out of time only when it does so again beside a clean run that passes', async () => {
    const script = scripted((who) => (who === null ? passed() : ended([OUT_OF_TIME])));
    await runMutants(script.pool, mutants('a', 'b', 'c'), 3);
    // Three clean runs; the three mutants; then two of them beside a clean run, and the third.
    expect(script.runs.map((run) => [run.who, run.lanes])).toEqual([
      [null, 3],
      [null, 3],
      [null, 3],
      ['a', 3],
      ['b', 3],
      ['c', 3],
      [null, 3],
      ['a', 3],
      ['b', 3],
      [null, 3],
      ['c', 3],
    ]);
    expect(script.most()).toBe(3);
    expect([...script.landed.values()]).toEqual(['caught', 'caught', 'caught']);
    expect(script.said).toContain(
      'again a (0.5 s): caught, to be run again beside a clean run: page.test.tsx > loads: Test timed out in 5000ms.',
    );
    expect(script.said).toContain(
      'caught a (0.5 s, beside a clean run): page.test.tsx > loads: Test timed out in 5000ms.',
    );
  });

  it('calls a mutant MISSED when its tests pass the second time: the first was the load', async () => {
    const script = scripted((who, nth) => {
      if (who === null) return passed();
      return who === 'flaky' && nth === 1 ? ended([OUT_OF_TIME]) : ended();
    });
    await runMutants(script.pool, mutants('flaky', 'steady'), 2);
    expect([...script.landed]).toEqual([
      ['steady', 'MISSED'],
      ['flaky', 'MISSED'],
    ]);
  });

  it('is an ERROR when the clean run beside it fails too, unless the verdict needs nothing', async () => {
    const script = scripted((who, nth) => {
      // The control passes; the clean run beside the doubted mutants does not.
      if (who === null) return nth <= 3 ? passed() : ended([OUT_OF_TIME]);
      if (who === 'timeout') return ended([OUT_OF_TIME]);
      if (who === 'passes-later') return nth === 1 ? ended([OUT_OF_TIME]) : ended();
      return nth === 1 ? ended([OUT_OF_TIME]) : ended([QUICK]);
    });
    await runMutants(script.pool, mutants('timeout', 'passes-later', 'quick-later'), 3);
    expect([...script.landed]).toEqual([
      ['timeout', 'ERROR'],
      ['passes-later', 'MISSED'],
      ['quick-later', 'caught'],
    ]);
    expect(script.said).toContain(
      'ERROR timeout (0.5 s): the tests fail without the mutant as well, so the machine is too busy to judge it now: 1 failing: page.test.tsx > loads: Test timed out in 5000ms.',
    );
  });

  it('doubts a failing test that ran longer than it passes in the control, and no other', async () => {
    const script = scripted((who, nth, lanes) => {
      if (who === null) return passed({ [WAITED.where]: nth === 1 ? 1250 : 700 });
      if (who === 'no-later') return ended([WAITED]);
      return ended([{ ...WAITED, ms: lanes === 2 && nth === 1 ? 2400 : 1300 }]);
    });
    await runMutants(script.pool, mutants('no-later', 'waited'), 2);
    expect(script.runs.map((run) => run.who)).toEqual([
      null,
      null,
      'no-later',
      'waited',
      null,
      'waited',
    ]);
    expect([...script.landed]).toEqual([
      ['no-later', 'caught'],
      ['waited', 'caught'],
    ]);
  });

  it('runs the mutants one at a time when the tests pass only alone', async () => {
    const script = scripted((who, nth, lanes) => {
      if (who === null) {
        if (lanes === 2) return ended([{ ...QUICK, why: 'The port is taken.' }]);
        // Alone: the control and the run after `out-of-time` pass, the one after `busy` fails.
        return nth === 5 ? ended([OUT_OF_TIME]) : passed();
      }
      if (who === 'waited') return ended([WAITED]);
      return who === 'missed' ? ended() : ended([OUT_OF_TIME]);
    });
    await runMutants(script.pool, mutants('waited', 'out-of-time', 'missed', 'busy'), 2);
    expect(script.runs.map((run) => [run.who, run.lanes])).toEqual([
      [null, 2],
      [null, 2],
      [null, 1],
      ['waited', 1],
      ['out-of-time', 1],
      [null, 1],
      ['missed', 1],
      ['busy', 1],
      [null, 1],
    ]);
    expect(script.most()).toBe(2);
    expect(script.said[0]).toBe(
      'The tests pass alone but not in 2 runs side by side, so the mutants run one at a time: 1 failing: a.test.ts > adds: The port is taken.',
    );
    // Alone, a test that waited is believed; one that ran out of time needs the clean run after.
    expect([...script.landed]).toEqual([
      ['waited', 'caught'],
      ['out-of-time', 'caught'],
      ['missed', 'MISSED'],
      ['busy', 'ERROR'],
    ]);
    expect(script.said).toContain(
      'caught out-of-time (0.5 s, before a clean run): page.test.tsx > loads: Test timed out in 5000ms.',
    );
  });
});
