// One test run for the mutation runner (`run.ts`): Vitest in the current directory, with that
// directory's own config and its own Vitest (the one `pnpm exec vitest` starts there), and the
// job's mutant applied as its file loads (none: a clean run). A run with a mutant stops at its
// first failure, and runs again in full when the stop kept no failure. Reads the job (`Job`,
// JSON) from stdin; prints `OUTCOME_MARK` and the outcome (`RunOutcome`, JSON) on one line; exits
// 0 whatever failed.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mutantPlugin } from './plugin.ts';
import { killTree } from './tree.ts';
import {
  type Job,
  lostToBail,
  OUTCOME_MARK,
  outcomeOf,
  type RunOutcome,
  type TaskLike,
} from './verdict.ts';

/**
 * What the worker uses of `vitest/node`. The package under test brings its Vitest, loaded from
 * there at run time: this one's types would describe another copy.
 */
interface VitestNode {
  startVitest(
    filters: string[],
    options: Readonly<Record<string, unknown>>,
    viteOverrides: { readonly plugins: readonly unknown[] },
  ): Promise<{
    readonly projects: readonly {
      readonly name: string;
      readonly vite: { readonly config: { readonly plugins: readonly unknown[] } };
    }[];
    readonly state: {
      getFiles(): readonly TaskLike[];
      getUnhandledErrors(): readonly unknown[];
    };
    /** True once a run is being stopped, as `bail` does at a failure. */
    readonly isCancelling: boolean;
    close(): Promise<void>;
  }>;
}

async function readJob(): Promise<Job> {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return JSON.parse(text) as Job;
}

const job = await readJob();
// A runner that was stopped ends no run: a run it no longer waits for ends itself, with the
// Vitest workers under it.
setTimeout(() => killTree(process.pid), job.timeoutMs + 30_000).unref();

const fromHere = createRequire(join(process.cwd(), 'package.json'));
const { startVitest } = (await import(
  pathToFileURL(fromHere.resolve('vitest/node')).href
)) as VitestNode;

/** One Vitest run of the job; `bail`: stop at the first failure. Whether it stopped is `bailed`. */
async function runTests(bail: boolean): Promise<{ outcome: RunOutcome; bailed: boolean }> {
  const { plugin, trace } = mutantPlugin(job.mutant);
  const vitest = await startVitest(
    [...job.filters],
    {
      run: true,
      watch: false,
      bail: bail ? 1 : 0,
      maxWorkers: job.maxWorkers,
      // Off, or every run of a file is served the transform of its first mutant (see `plugin.ts`).
      fsModuleCache: false,
      // Nothing of a mutant's run is kept: not its failures, which order the next run's files.
      cache: false,
      // Quiet: the runner reads the outcome, not a report.
      reporters: [{}],
    },
    { plugins: [plugin] },
  );
  // A project with a Vite server of its own does not inherit the plugin.
  const unreached = vitest.projects
    .filter((project) => !project.vite.config.plugins.includes(plugin))
    .map((project) => project.name || 'the root project');
  const outcome = outcomeOf(
    vitest.state.getFiles(),
    vitest.state.getUnhandledErrors(),
    trace,
    unreached,
  );
  const bailed = vitest.isCancelling;
  await vitest.close();
  return { outcome, bailed };
}

// A mutant is caught by its first failure; a clean run must show every test passing. A stop that
// kept no failure (`lostToBail`) runs again in full, so the failure it stopped at is seen.
const first = await runTests(job.mutant !== null);
const { outcome } = lostToBail(first.outcome, first.bailed) ? await runTests(false) : first;
process.stdout.write(`\n${OUTCOME_MARK}${JSON.stringify(outcome)}\n`, () => process.exit(0));
