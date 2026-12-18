// From a run of the tests to a verdict on its mutant, in two steps: what the run showed
// (`outcomeOf`, in the worker, from Vitest's tasks and the plugin's record) and what that says of
// the mutant (`judge`, in the runner). Pure, so each rule is pinned by a test.
import type { Mutant, MutantTrace } from './plugin.ts';

/** One run for the worker: the tests of `filters`, with `mutant` (none: a clean run). */
export interface Job {
  readonly mutant: Mutant | null;
  readonly filters: readonly string[];
  /** Vitest's `maxWorkers`: the runs side by side share the machine. */
  readonly maxWorkers: number;
  /** After this long the runner ends the run; a little later the run ends by itself. */
  readonly timeoutMs: number;
}

/** A test, a hook or a file that failed. */
export interface Failure {
  /** `file > suite > test`, or the file alone when it failed outside its tests. */
  readonly where: string;
  /** The first line of the error. */
  readonly why: string;
  /** How long the failing test ran; `null` outside a test. */
  readonly ms: number | null;
}

/** What one run showed. */
export interface RunOutcome {
  /** Test files run. */
  readonly files: number;
  readonly failures: number;
  /** The first `FAILURES_KEPT` of them. */
  readonly failed: readonly Failure[];
  /** How long each test that passed ran, by its `where`. */
  readonly passed: Readonly<Record<string, number>>;
  /** Times the mutant's file was loaded, mutated (`MutantTrace.applied`). */
  readonly applied: number;
  /** Why the run says nothing of the mutant; `null` when it does. */
  readonly problem: string | null;
}

/** What of a Vitest task the outcome reads (`RunnerTestFile` and its tasks fit). */
export interface TaskLike {
  readonly type: string;
  readonly name: string;
  readonly tasks?: readonly TaskLike[];
  readonly result?: {
    readonly state?: string;
    readonly duration?: number;
    readonly errors?: readonly unknown[];
  };
}

export const FAILURES_KEPT = 10;

/** Starts the line a worker prints its outcome on: Vitest and the tests may print their own. */
export const OUTCOME_MARK = 'md-mutant-outcome ';

function firstLine(error: unknown): string {
  const message =
    typeof error === 'object' && error !== null && 'message' in error
      ? String(error.message)
      : String(error);
  return (message.split('\n')[0] ?? '').slice(0, 300);
}

/**
 * What a run showed: every task that failed with an error of its own (a test, a suite's hook, a
 * file that did not load), every error outside a task, the time of every test that passed, and
 * the plugin's record. `unreached` names the projects whose Vite server does not hold the plugin.
 */
export function outcomeOf(
  files: readonly TaskLike[],
  unhandled: readonly unknown[],
  trace: MutantTrace,
  unreached: readonly string[],
): RunOutcome {
  const failed: Failure[] = unhandled.map((error) => ({
    where: 'outside any test',
    why: firstLine(error),
    ms: null,
  }));
  const passed: Record<string, number> = {};
  const visit = (task: TaskLike, where: string): void => {
    const { state, duration, errors = [] } = task.result ?? {};
    if (state === 'fail' && errors.length > 0) {
      const ms = task.type === 'test' ? (duration ?? null) : null;
      failed.push({ where, why: firstLine(errors[0]), ms });
    }
    if (state === 'pass' && task.type === 'test' && duration !== undefined) {
      // Two tests of one name: the slower one speaks for both.
      passed[where] = Math.max(passed[where] ?? 0, duration);
    }
    for (const child of task.tasks ?? []) visit(child, `${where} > ${child.name}`);
  };
  for (const file of files) {
    const before = failed.length;
    visit(file, file.name);
    // Failed with no error to show: still a failure, of the file.
    if (file.result?.state === 'fail' && failed.length === before) {
      failed.push({ where: file.name, why: 'failed', ms: null });
    }
  }
  const problem =
    unreached.length > 0
      ? `The tests of ${unreached.join(', ')} run in a Vite server of their own, where no mutant is applied: run Vitest in the package's directory, not at a root with projects.`
      : trace.problem;
  return {
    files: files.length,
    failures: failed.length,
    failed: failed.slice(0, FAILURES_KEPT),
    passed,
    applied: trace.applied,
    problem,
  };
}

/**
 * What a mutant came to:
 *
 * - `caught`: a test failed because of it;
 * - `MISSED`: every test passed with it;
 * - `TIMEOUT`: the run did not end in time, as with an endless loop. Never a catch;
 * - `INVALID`: it could not be applied where its file is used, so no run says anything of it;
 * - `ERROR`: the run broke, or failed without the mutant.
 */
export const VERDICTS = ['caught', 'MISSED', 'TIMEOUT', 'INVALID', 'ERROR'] as const;
export type Verdict = (typeof VERDICTS)[number];

/** What a worker came back with. */
export interface Run {
  /** `null`: it ended without an outcome. */
  readonly outcome: RunOutcome | null;
  /** The runner ended it. */
  readonly timedOut: boolean;
  /** Everything it printed. */
  readonly output: string;
}

/**
 * Whether a run that stopped at its first failure (`bailed`) must run again in full: Vitest stops
 * on a failure it has counted, but when two files fail at once the stop can come before either
 * file's results are kept, and the run then shows no failure at all, which would read as `MISSED`.
 */
export function lostToBail(outcome: RunOutcome, bailed: boolean): boolean {
  return bailed && outcome.failures === 0 && outcome.problem === null;
}

/** Why a clean run does not show the tests passing; `null` when it does. */
export function cleanProblem(run: Run): string | null {
  if (run.timedOut) return 'it did not end in time';
  if (run.outcome === null) return `it gave no outcome: ${run.output.trim().slice(-1500)}`;
  if (run.outcome.problem !== null) return run.outcome.problem;
  if (run.outcome.files === 0) return 'no test file matches';
  if (run.outcome.failures === 0) return null;
  const failed = run.outcome.failed.map((failure) => `${failure.where}: ${failure.why}`);
  return `${run.outcome.failures} failing: ${failed.join('; ')}`;
}

/**
 * What a verdict needs before it stands:
 *
 * - `nothing`: it stands whatever else the machine was doing;
 * - `quiet`: a run with no other run beside it, or a clean run beside it that passes. A catch by
 *   a test that ran longer than it does when it passes (it may have waited for something the
 *   load held up) or by a failure outside a test, and a broken run, may be the load's doing;
 * - `witness`: a clean run that passes, beside it or right after it. A test that ran out of time
 *   says as much of the machine as of the mutant: when it is busy, whole files of tests time out
 *   with no mutant at all.
 */
export const NEEDS = ['nothing', 'quiet', 'witness'] as const;
export type Need = (typeof NEEDS)[number];

export interface Judgement {
  readonly verdict: Verdict;
  readonly detail: string;
  readonly needs: Need;
}

/** How long each test runs when it passes, by its `where` (`RunOutcome.passed`). */
export type PassingTimes = ReadonlyMap<string, number>;

/** A failing test quicker than this did not wait long for anything. */
export const QUICK_MS = 250;

/** The slowest each test passed in `outcomes`: clean runs, under the load mutants will run in. */
export function passingTimes(outcomes: readonly RunOutcome[]): PassingTimes {
  const times = new Map<string, number>();
  for (const outcome of outcomes) {
    for (const [where, ms] of Object.entries(outcome.passed)) {
      times.set(where, Math.max(times.get(where) ?? 0, ms));
    }
  }
  return times;
}

function needOf(failure: Failure, passing: PassingTimes): Need {
  if (/tim(ed|e) ?out/i.test(failure.why)) return 'witness';
  if (failure.ms === null) return 'quiet';
  // A test fails at an assertion sooner than it passes; one that failed later was kept waiting.
  const usual = passing.get(failure.where) ?? 0;
  return failure.ms < Math.max(QUICK_MS, usual * 1.1) ? 'nothing' : 'quiet';
}

function described(failure: Failure): string {
  return `${failure.where}: ${failure.why}`;
}

/** The verdict of one run. `passing`: how long the tests run with no mutant, when that is known. */
export function judge(run: Run, passing: PassingTimes = new Map()): Judgement {
  const { outcome, timedOut, output } = run;
  if (timedOut) {
    return { verdict: 'TIMEOUT', detail: 'the run did not end in time', needs: 'nothing' };
  }
  if (outcome === null) {
    const tail = output.trim().slice(-400);
    return { verdict: 'ERROR', detail: `the run gave no outcome: ${tail}`, needs: 'quiet' };
  }
  if (outcome.problem !== null) {
    return { verdict: 'INVALID', detail: outcome.problem, needs: 'nothing' };
  }
  const [first] = outcome.failed;
  if (outcome.failures === 0 || first === undefined) {
    const detail = outcome.applied === 0 ? 'no test loads the file' : '';
    return { verdict: 'MISSED', detail, needs: 'nothing' };
  }
  if (outcome.applied === 0) {
    // The control passed, and this run never used the mutant: the failure is not its doing.
    return {
      verdict: 'ERROR',
      detail: `failed without the mutant, which no test had loaded: ${described(first)}`,
      needs: 'quiet',
    };
  }
  // The failure that needs least: one quick failing test settles it.
  const best = outcome.failed.reduce((least, failure) =>
    NEEDS.indexOf(needOf(failure, passing)) < NEEDS.indexOf(needOf(least, passing))
      ? failure
      : least,
  );
  return { verdict: 'caught', detail: described(best), needs: needOf(best, passing) };
}
