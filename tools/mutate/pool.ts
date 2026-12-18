// The order of a mutation run (`run.ts`): the control, the mutants side by side, then again,
// beside a clean run, those whose verdict the load could explain. It starts no process: `run` does,
// so the tests script the runs and pin what is believed when.
import type { Mutant } from './plugin.ts';
import { cleanProblem, judge, passingTimes, type Run, type Verdict } from './verdict.ts';

export interface Named {
  readonly name: string;
  readonly mutant: Mutant;
}

/** A run and how long it took. */
export type TimedRun = Run & { readonly ms: number };

/** What the pool works with. */
export interface Pool {
  /** One run of the tests among `lanes` side by side, with `mutant` (none: a clean run). */
  readonly run: (mutant: Mutant | null, lanes: number, timeoutMs: number) => Promise<TimedRun>;
  /** A line for the person. */
  readonly say: (line: string) => void;
  /** A mutant's verdict, once. Its line is said too. */
  readonly land: (name: string, verdict: Verdict) => void;
}

/** How long a control run may take when no timeout is given. */
export const CONTROL_TIMEOUT_MS = 600_000;
/** A mutant's run may take this many times the slowest control run, and at least the minimum. */
export const TIMEOUT_FACTOR = 10;
export const MIN_TIMEOUT_MS = 120_000;

function oneLine(text: string, length: number): string {
  return text.replaceAll(/\s+/g, ' ').slice(0, length);
}

/** `1.2 s`: seconds to a tenth. */
function seconds(ms: number): string {
  const tenths = Math.round(ms / 100);
  return `${Math.floor(tenths / 10)}.${tenths % 10} s`;
}

/** `1 mutant`, `17 mutants`. */
export function counted(mutants: number): string {
  return mutants === 1 ? '1 mutant' : `${mutants} mutants`;
}

/** The line of a verdict: `caught name (1.2 s, beside a clean run): file > test: why`. */
export function verdictLine(
  name: string,
  verdict: Verdict,
  detail: string,
  ms: number,
  how?: string,
): string {
  const backed = how === undefined ? '' : `, ${how}`;
  const why = detail === '' ? '' : `: ${oneLine(detail, 240)}`;
  return `${verdict} ${name} (${seconds(ms)}${backed})${why}`;
}

/** Clean runs, `lanes` side by side: the first problem among them, and the runs. */
async function control(pool: Pool, lanes: number, timeoutMs: number) {
  const runs = await Promise.all(
    Array.from({ length: lanes }, () => pool.run(null, lanes, timeoutMs)),
  );
  return { problem: runs.map(cleanProblem).find((problem) => problem !== null) ?? null, runs };
}

/**
 * Runs the control, then every mutant of `pending`, at most `jobs` side by side, landing each
 * verdict. Returns why no mutant could be judged (the control does not pass), or `null`.
 */
export async function runMutants(
  pool: Pool,
  pending: readonly Named[],
  jobs: number,
  givenTimeoutMs?: number,
): Promise<string | null> {
  // The tests must pass under the load the mutants are judged under: as many clean runs side by
  // side as mutants will run. Tests that pass only alone make the mutants run one at a time.
  const controlTimeoutMs = givenTimeoutMs ?? CONTROL_TIMEOUT_MS;
  let lanes = Math.max(1, Math.min(jobs, pending.length));
  let clean = await control(pool, lanes, controlTimeoutMs);
  if (clean.problem !== null && lanes > 1) {
    const together = clean.problem;
    clean = await control(pool, 1, controlTimeoutMs);
    if (clean.problem === null) {
      pool.say(
        `The tests pass alone but not in ${lanes} runs side by side, so the mutants run one at a time: ${oneLine(together, 400)}`,
      );
      lanes = 1;
    }
  }
  if (clean.problem !== null) return clean.problem;
  const outcomes = clean.runs.flatMap((run) => (run.outcome === null ? [] : [run.outcome]));
  const passing = passingTimes(outcomes);
  const slowestMs = Math.max(...clean.runs.map((run) => run.ms));
  const timeoutMs = givenTimeoutMs ?? Math.max(MIN_TIMEOUT_MS, TIMEOUT_FACTOR * slowestMs);
  const how = lanes === 1 ? 'one run at a time' : `${lanes} runs side by side`;
  pool.say(
    `control passes: ${outcomes[0]?.files ?? 0} test files, ${how}, ${seconds(slowestMs)}; ` +
      `${counted(pending.length)}, each ${Math.round(timeoutMs / 1000)} s at most`,
  );
  const land = (name: string, verdict: Verdict, detail: string, ms: number, backed?: string) => {
    pool.land(name, verdict);
    pool.say(verdictLine(name, verdict, detail, ms, backed));
  };
  const busy = (problem: string): string =>
    `the tests fail without the mutant as well, so the machine is too busy to judge it now: ${problem}`;

  // Side by side, what the load could explain waits for a run beside a clean one.
  const doubted: Named[] = [];
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < pending.length) {
      const each = pending[next];
      next += 1;
      if (each === undefined) return;
      const run = await pool.run(each.mutant, lanes, timeoutMs);
      const { verdict, detail, needs } = judge(run, passing);
      if (lanes > 1 && needs !== 'nothing') {
        doubted.push(each);
        pool.say(
          `again ${each.name} (${seconds(run.ms)}): ${verdict}, to be run again beside a clean run: ${oneLine(detail, 200)}`,
        );
      } else if (needs === 'witness') {
        // One at a time, nothing runs beside it: the clean run comes right after.
        const problem = cleanProblem(await pool.run(null, 1, timeoutMs));
        if (problem === null) land(each.name, verdict, detail, run.ms, 'before a clean run');
        else land(each.name, 'ERROR', busy(problem), run.ms);
      } else {
        land(each.name, verdict, detail, run.ms);
      }
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));

  // The same load as before, with a clean run in it: what fails beside one that passes fails by
  // the mutant. When the clean run fails too, only a verdict that needs nothing stands.
  const beside = Math.max(1, lanes - 1);
  for (let at = 0; at < doubted.length; at += beside) {
    const batch = doubted.slice(at, at + beside);
    const [witness, ...runs] = await Promise.all([
      pool.run(null, lanes, timeoutMs),
      ...batch.map((each) => pool.run(each.mutant, lanes, timeoutMs)),
    ]);
    const problem = cleanProblem(witness);
    batch.forEach((each, index) => {
      const run = runs[index];
      if (run === undefined) return;
      const { verdict, detail, needs } = judge(run, passing);
      if (problem === null) land(each.name, verdict, detail, run.ms, 'beside a clean run');
      else if (needs === 'nothing') land(each.name, verdict, detail, run.ms);
      else land(each.name, 'ERROR', busy(problem), run.ms);
    });
  }
  return null;
}
