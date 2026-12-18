import { describe, expect, it } from 'vitest';
import {
  cleanProblem,
  FAILURES_KEPT,
  type Failure,
  judge,
  lostToBail,
  outcomeOf,
  passingTimes,
  QUICK_MS,
  type RunOutcome,
  type TaskLike,
} from './verdict.ts';

const APPLIED = { applied: 1, problem: null };

function test(name: string, state: string, ms = 3, message?: string): TaskLike {
  const errors = message === undefined ? [] : [{ message }];
  return { type: 'test', name, result: { state, duration: ms, errors } };
}

function suite(name: string, tasks: readonly TaskLike[], state = 'pass'): TaskLike {
  return { type: 'suite', name, tasks, result: { state } };
}

describe('what a run showed', () => {
  it('is clean when every test passed, and keeps how long each ran', () => {
    const files = [
      suite('a.test.ts', [
        test('adds', 'pass', 3),
        test('skips', 'skip'),
        suite('the feed', [test('adds', 'pass', 40), test('adds', 'pass', 7)]),
      ]),
    ];
    expect(outcomeOf(files, [], APPLIED, [])).toEqual({
      files: 1,
      failures: 0,
      failed: [],
      // Two tests of one name in one suite: the slower.
      passed: { 'a.test.ts > adds': 3, 'a.test.ts > the feed > adds': 40 },
      applied: 1,
      problem: null,
    });
  });

  it('names each failing test with the first line of its error and how long it ran', () => {
    const inner = suite(
      'the feed',
      [test('refills', 'fail', 12, "expected 'spliceBars' to be 'setBars'\n  at feed.ts")],
      'fail',
    );
    const files = [suite('feed.test.ts', [test('loads', 'pass'), inner], 'fail')];
    expect(outcomeOf(files, [], APPLIED, [])).toMatchObject({
      failures: 1,
      failed: [
        {
          where: 'feed.test.ts > the feed > refills',
          why: "expected 'spliceBars' to be 'setBars'",
          ms: 12,
        },
      ],
      passed: { 'feed.test.ts > loads': 3 },
    });
  });

  it('counts a hook that failed, with no time of its own', () => {
    const hooked: TaskLike = {
      type: 'suite',
      name: 'with a server',
      tasks: [test('answers', 'skip')],
      result: { state: 'fail', errors: [new Error('The port is taken.')] },
    };
    expect(outcomeOf([suite('a.test.ts', [hooked], 'fail')], [], APPLIED, []).failed).toEqual([
      { where: 'a.test.ts > with a server', why: 'The port is taken.', ms: null },
    ]);
  });

  it('counts a file that did not load, as a mutant that does not compile leaves it', () => {
    const broken: TaskLike = {
      type: 'suite',
      name: 'a.test.ts',
      tasks: [],
      result: { state: 'fail', errors: [{ message: 'Unexpected token' }] },
    };
    const outcome = outcomeOf([broken, suite('b.test.ts', [], 'fail')], [], APPLIED, []);
    expect(outcome.failures).toBe(2);
    expect(outcome.failed).toEqual([
      { where: 'a.test.ts', why: 'Unexpected token', ms: null },
      { where: 'b.test.ts', why: 'failed', ms: null },
    ]);
  });

  it('counts an error outside any test', () => {
    const files = [suite('a.test.ts', [test('adds', 'pass')])];
    expect(outcomeOf(files, ['boom'], APPLIED, []).failed).toEqual([
      { where: 'outside any test', why: 'boom', ms: null },
    ]);
  });

  it('keeps the first failures and counts them all', () => {
    const tests = Array.from({ length: FAILURES_KEPT + 5 }, (_, index) =>
      test(`t${index}`, 'fail', 1, 'no'),
    );
    const outcome = outcomeOf([suite('a.test.ts', tests, 'fail')], [], APPLIED, []);
    expect(outcome.failures).toBe(FAILURES_KEPT + 5);
    expect(outcome.failed).toHaveLength(FAILURES_KEPT);
  });

  it('carries the plugin’s record', () => {
    const trace = {
      applied: 0,
      problem: 'Another plugin loads x.ts, so the mutant is not applied.',
    };
    expect(outcomeOf([], [], trace, [])).toMatchObject({ applied: 0, problem: trace.problem });
  });

  it('says nothing of the mutant when a project runs in a Vite server without the plugin', () => {
    const outcome = outcomeOf([], [], APPLIED, ['@md/web', '@md/core']);
    expect(outcome.problem).toMatch(/^The tests of @md\/web, @md\/core run in a Vite server/);
  });
});

function outcome(change: Partial<RunOutcome> = {}): RunOutcome {
  const failed = change.failed ?? [];
  const base = { files: 3, failures: failed.length, failed, passed: {}, applied: 1, problem: null };
  return { ...base, ...change };
}

function ran(change: Partial<RunOutcome> = {}) {
  return { outcome: outcome(change), timedOut: false, output: '' };
}

const QUICK: Failure = { where: 'a.test.ts > adds', why: 'expected 1 to be 2', ms: 4 };
const SLOW: Failure = {
  where: 'page.test.tsx > shows',
  why: 'expected null not to be null',
  ms: 1100,
};
const OUT_OF_TIME: Failure = {
  where: 'page.test.tsx > loads',
  why: 'Test timed out in 5000ms.',
  ms: 5003,
};
const NOT_LOADED: Failure = { where: 'a.test.ts', why: 'Unexpected token', ms: null };

describe('a run stopped at its first failure', () => {
  it('runs again in full when the stop kept no failure, and only then', () => {
    // Two files failing at once: Vitest stopped on a failure, but neither file's results were kept.
    expect(lostToBail(outcome({}), true)).toBe(true);
    expect(lostToBail(outcome({ failures: 1, failed: [QUICK] }), true)).toBe(false);
    expect(lostToBail(outcome({}), false)).toBe(false);
    expect(lostToBail(outcome({ problem: 'no plugin' }), true)).toBe(false);
  });
});

describe('a clean run', () => {
  it('shows the tests passing when files ran and none failed', () => {
    expect(cleanProblem(ran({ applied: 0 }))).toBeNull();
  });

  it('shows nothing when it did not end or gave no outcome', () => {
    expect(cleanProblem({ outcome: null, timedOut: true, output: '' })).toBe(
      'it did not end in time',
    );
    expect(cleanProblem({ outcome: null, timedOut: false, output: ' Error: no config\n' })).toBe(
      'it gave no outcome: Error: no config',
    );
  });

  it('shows nothing when no test file ran: every mutant would be MISSED', () => {
    expect(cleanProblem(ran({ files: 0 }))).toBe('no test file matches');
  });

  it('shows nothing when a project is out of the plugin’s reach', () => {
    const problem = 'The tests of @md/core run in a Vite server of their own.';
    expect(cleanProblem(ran({ problem }))).toBe(problem);
  });

  it('names what fails', () => {
    expect(cleanProblem(ran({ failed: [QUICK, OUT_OF_TIME] }))).toBe(
      '2 failing: a.test.ts > adds: expected 1 to be 2; page.test.tsx > loads: Test timed out in 5000ms.',
    );
  });
});

describe('how long the tests run when they pass', () => {
  it('is the slowest each test ran in the clean runs', () => {
    const times = passingTimes([
      outcome({ passed: { 'a > adds': 3, 'page > shows': 700 } }),
      outcome({ passed: { 'a > adds': 5, 'page > shows': 640, 'page > loads': 90 } }),
    ]);
    expect([...times]).toEqual([
      ['a > adds', 5],
      ['page > shows', 700],
      ['page > loads', 90],
    ]);
  });
});

describe('the verdict of a run', () => {
  it('is MISSED when every test passed', () => {
    expect(judge(ran())).toEqual({ verdict: 'MISSED', detail: '', needs: 'nothing' });
  });

  it('is MISSED, saying why, when no test loaded the mutant’s file', () => {
    expect(judge(ran({ applied: 0 }))).toEqual({
      verdict: 'MISSED',
      detail: 'no test loads the file',
      needs: 'nothing',
    });
  });

  it('is caught for good by a quick failing test', () => {
    expect(judge(ran({ failed: [QUICK] }))).toEqual({
      verdict: 'caught',
      detail: 'a.test.ts > adds: expected 1 to be 2',
      needs: 'nothing',
    });
    const edge = { ...QUICK, ms: QUICK_MS - 1 };
    expect(judge(ran({ failed: [edge] })).needs).toBe('nothing');
  });

  it('is caught for good by a slow test that failed no later than it passes', () => {
    const passing = new Map([[SLOW.where, 1050]]);
    expect(judge(ran({ failed: [SLOW] }), passing).needs).toBe('nothing');
    expect(judge(ran({ failed: [{ ...SLOW, ms: 600 }] }), passing).needs).toBe('nothing');
  });

  it('is doubted when the failing test ran longer than it passes: it may have waited', () => {
    expect(judge(ran({ failed: [SLOW] }))).toMatchObject({ verdict: 'caught', needs: 'quiet' });
    const passing = new Map([[SLOW.where, 90]]);
    expect(judge(ran({ failed: [SLOW] }), passing).needs).toBe('quiet');
    expect(judge(ran({ failed: [{ ...SLOW, ms: QUICK_MS }] }), passing).needs).toBe('quiet');
  });

  it('is doubted when what failed was not a test', () => {
    expect(judge(ran({ failed: [NOT_LOADED] }))).toEqual({
      verdict: 'caught',
      detail: 'a.test.ts: Unexpected token',
      needs: 'quiet',
    });
  });

  it('needs a clean run as witness when the test ran out of time', () => {
    expect(judge(ran({ failed: [OUT_OF_TIME] }))).toEqual({
      verdict: 'caught',
      detail: 'page.test.tsx > loads: Test timed out in 5000ms.',
      needs: 'witness',
    });
    // However long the test may take when it passes.
    const passing = new Map([[OUT_OF_TIME.where, 6000]]);
    expect(judge(ran({ failed: [OUT_OF_TIME] }), passing).needs).toBe('witness');
    const hook: Failure = {
      where: 'a.test.ts > suite',
      why: 'Hook timed out in 10000ms.',
      ms: null,
    };
    expect(judge(ran({ failed: [hook] })).needs).toBe('witness');
  });

  it('rests on the failure that needs least', () => {
    expect(judge(ran({ failed: [OUT_OF_TIME, SLOW, QUICK] }))).toEqual({
      verdict: 'caught',
      detail: 'a.test.ts > adds: expected 1 to be 2',
      needs: 'nothing',
    });
    expect(judge(ran({ failed: [OUT_OF_TIME, SLOW] }))).toMatchObject({
      detail: 'page.test.tsx > shows: expected null not to be null',
      needs: 'quiet',
    });
  });

  it('is never caught when the run did not end in time', () => {
    expect(judge({ outcome: null, timedOut: true, output: '' })).toEqual({
      verdict: 'TIMEOUT',
      detail: 'the run did not end in time',
      needs: 'nothing',
    });
    expect(judge({ ...ran({ failed: [QUICK] }), timedOut: true }).verdict).toBe('TIMEOUT');
  });

  it('is an ERROR to try again when the run gave no outcome', () => {
    expect(judge({ outcome: null, timedOut: false, output: 'Error: no config\n' })).toEqual({
      verdict: 'ERROR',
      detail: 'the run gave no outcome: Error: no config',
      needs: 'quiet',
    });
  });

  it('is an ERROR, not a catch, when a test failed before the mutant was ever loaded', () => {
    expect(judge(ran({ failed: [QUICK], applied: 0 }))).toEqual({
      verdict: 'ERROR',
      detail:
        'failed without the mutant, which no test had loaded: a.test.ts > adds: expected 1 to be 2',
      needs: 'quiet',
    });
  });

  it('is INVALID when the mutant was not applied where its file is used', () => {
    const problem = 'The file is also loaded as x.ts?raw, which is not mutated.';
    expect(judge(ran({ failed: [QUICK], problem }))).toEqual({
      verdict: 'INVALID',
      detail: problem,
      needs: 'nothing',
    });
  });
});
