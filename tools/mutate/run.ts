// The mutation runner: proves that tests can fail by running them against mutants of the code,
// several at a time. A mutant is one exact replacement of text in one source file. Each runs in a
// Vitest of its own (`worker.ts`) that loads the file mutated (`plugin.ts`): nothing changes on
// disk, so the mutants of one checkout run side by side, in the checkout other work goes on in, and
// a crash or a timeout leaves nothing to restore.
//
// Usage: node tools/mutate/run.ts <config.json> [--jobs N] [--only a,b] [--timeout SECONDS]
//
//   --jobs N      mutants run side by side (default: a quarter of the machine's threads, 2 or more)
//   --only a,b    only the mutants of these names (once per name when a name has a comma)
//   --timeout S   how long one run may take (default: ten times the control's, 120 s or more)
//
// The config is JSON:
//   {
//     "cwd":       the directory the test command runs in and the mutants' paths start at,
//     "test":      "pnpm exec vitest run <filters…>", "pnpm --filter <package> exec vitest run …"
//                  or "npx vitest run …"; or, in its place, "filters": [<filters…>],
//     "mutations": [[name, path, text, replacement], …]   the text occurs exactly once in the file
//   }
// Vitest must run in a package's own directory (`cwd`, or the package `--filter` names). At a root
// with `projects`, each project has a Vite server of its own that no mutant reaches: refused.
//
// It prints a line per mutant as its verdict lands, then the counts:
//   caught   a test failed because of the mutant; the line names the test
//   MISSED   every test passed with it: no test can fail there, or the mutant changes nothing
//   TIMEOUT  the run did not end in time (an endless loop, usually); never counted as caught
//   INVALID  the text is not in the file exactly once, or the mutant cannot be applied in memory
//   ERROR    the run broke, or failed without the mutant
// and exits 0 when every mutant is caught, 1 when not, 2 when nothing could be judged.
//
// What keeps a verdict honest:
// - The control comes first: clean runs, as many side by side as the mutants will run, so the
//   tests are shown to pass under the load the mutants are judged under. Tests that pass only
//   alone (a fixed port, a shared file) make the mutants run one at a time.
// - A catch the load could explain is not believed at once: by a test that ran out of time, or
//   longer than it does when it passes (it may have waited for something the load held up), or by
//   a failure outside a test; nor is a broken run. Those mutants run again beside a clean run,
//   and their verdict stands only if that one passes ("beside a clean run" on their line). On a
//   busy machine whole files of tests time out with no mutant at all: then the verdict is ERROR.
// - Vitest's module cache on disk is off in every run; with it, the first mutant of a file would
//   be served to every later run (`plugin.ts`).
// - Only what Vite loads is mutated. A mutant whose file no test loads is MISSED and its line says
//   so: a file the tests read another way (`readFileSync`, a child process) is not mutated here.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTestCommand } from './command.ts';
import { counted, type Named, type Pool, runMutants, type TimedRun, verdictLine } from './pool.ts';
import { killTree } from './tree.ts';
import { type Job, OUTCOME_MARK, type RunOutcome, VERDICTS, type Verdict } from './verdict.ts';

interface Config {
  readonly cwd: string;
  readonly test?: string;
  readonly filters?: readonly string[];
  readonly mutations: readonly (readonly [string, string, string, string])[];
}

const USAGE =
  'usage: node tools/mutate/run.ts <config.json> [--jobs N] [--only a,b] [--timeout SECONDS]';
const WORKER = join(dirname(fileURLToPath(import.meta.url)), 'worker.ts');

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function flag(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  return args[at + 1] ?? fail(USAGE);
}

function positive(args: readonly string[], name: string): number | undefined {
  const text = flag(args, name);
  if (text === undefined) return undefined;
  const value = Number(text);
  return Number.isFinite(value) && value > 0 ? value : fail(USAGE);
}

/** The names `--only` gives: one whole name, or several between commas; `undefined` for all. */
function onlyOf(args: readonly string[], names: readonly string[]): string[] | undefined {
  const given = args.flatMap((arg, index) =>
    arg === '--only' ? [args[index + 1] ?? fail(USAGE)] : [],
  );
  if (given.length === 0) return undefined;
  return given.flatMap((value) => (names.includes(value) ? [value] : value.split(',')));
}

function minutes(ms: number): string {
  const whole = Math.round(ms / 1000);
  return `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, '0')}s`;
}

function readConfig(path: string): Config {
  let config: Partial<Config>;
  try {
    config = JSON.parse(readFileSync(path, 'utf8')) as Partial<Config>;
  } catch (error) {
    fail(`The config ${path} cannot be read: ${error instanceof Error ? error.message : error}`);
  }
  const mutations = config.mutations;
  const wellFormed =
    typeof config.cwd === 'string' &&
    Array.isArray(mutations) &&
    mutations.every(
      (each: unknown) =>
        Array.isArray(each) &&
        each.length === 4 &&
        each.every((part) => typeof part === 'string') &&
        each[2] !== '',
    );
  if (!wellFormed) {
    fail('The config needs `cwd` and `mutations`: [[name, path, text, replacement], …].');
  }
  return config as Config;
}

function subdirectories(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !/^(\.|node_modules$)/.test(entry.name))
      .map((entry) => join(dir, entry.name));
  } catch {
    return [];
  }
}

function packageNameIn(dir: string): unknown {
  try {
    return (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: unknown }).name;
  } catch {
    return undefined;
  }
}

/** The directory of the workspace package `name`: `root`, or one or two levels under it. */
function packageDir(root: string, name: string): string {
  const dirs = [root];
  for (const group of subdirectories(root)) dirs.push(group, ...subdirectories(group));
  return (
    dirs.find((dir) => packageNameIn(dir) === name) ??
    fail(`No package is named ${name} in ${root} or two levels under it.`)
  );
}

/** Where Vitest runs and the test filters it is given. */
function testRunOf(config: Config, cwd: string): { dir: string; filters: readonly string[] } {
  if (config.filters !== undefined) return { dir: cwd, filters: config.filters };
  const command = readTestCommand(config.test ?? '');
  if (command.kind === 'unreadable') {
    fail(
      `The config's test, "${config.test ?? ''}", cannot be run here. ${command.message} ` +
        'Give "pnpm [--filter <package>] exec vitest run <filters…>", or `filters`.',
    );
  }
  const dir = command.packageName === null ? cwd : packageDir(cwd, command.packageName);
  return { dir, filters: command.filters };
}

/** The runs in flight, to end with the runner. */
const running = new Set<number>();

/** One run of the tests in `dir`. */
function runOnce(dir: string, job: Job): Promise<TimedRun> {
  return new Promise((done) => {
    const began = Date.now();
    const child = spawn(process.execPath, [WORKER], {
      cwd: dir,
      env: {
        ...process.env,
        NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=2048',
      },
      // Elsewhere than Windows, the head of its own group: `killTree` ends the group.
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    const pid = child.pid;
    if (pid !== undefined) running.add(pid);
    let output = '';
    const keep = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (pid !== undefined) killTree(pid);
    }, job.timeoutMs);
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (pid !== undefined) running.delete(pid);
      const line = output.split('\n').findLast((each) => each.startsWith(OUTCOME_MARK));
      let outcome: RunOutcome | null = null;
      try {
        if (line !== undefined) outcome = JSON.parse(line.slice(OUTCOME_MARK.length)) as RunOutcome;
      } catch {
        // Cut short: no outcome.
      }
      done({ outcome, timedOut, output, ms: Date.now() - began });
    };
    child.on('error', (error) => {
      output += `\n${error.message}`;
      end();
    });
    child.on('close', end);
    // A worker that died at once no longer reads: its end says so.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(job));
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const configPath = args[0];
  if (configPath === undefined || configPath.startsWith('--')) fail(USAGE);
  const config = readConfig(configPath);
  const cwd = resolve(config.cwd);
  const names = config.mutations.map(([name]) => name);
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice !== undefined) fail(`Two mutants are named ${twice}: a verdict goes by the name.`);
  const only = onlyOf(args, names);
  const unknown = only?.find((name) => !names.includes(name));
  if (unknown !== undefined) fail(`No mutant is named ${unknown}: ${names.join(', ')}`);
  const threads = availableParallelism();
  const jobs = Math.max(1, Math.floor(positive(args, '--jobs') ?? Math.max(2, threads / 4)));
  const givenTimeout = positive(args, '--timeout');
  const { dir, filters } = testRunOf(config, cwd);
  const started = Date.now();
  const verdicts = new Map<string, Verdict>();

  // Each mutant is checked against its file as it is on disk, before any run.
  const pending: Named[] = [];
  const invalid = (name: string, why: string): void => {
    verdicts.set(name, 'INVALID');
    say(verdictLine(name, 'INVALID', why, 0));
  };
  for (const [name, path, from, to] of config.mutations) {
    if (only !== undefined && !only.includes(name)) continue;
    let file: string;
    let source: string;
    try {
      // The path Vite knows the file by: no link, and the case the disk has.
      file = realpathSync.native(resolve(cwd, path));
      source = readFileSync(file, 'utf8');
    } catch {
      invalid(name, `no file ${path}`);
      continue;
    }
    const count = source.split(from).length - 1;
    if (count === 1) pending.push({ name, mutant: { file, from, to } });
    else invalid(name, `the text is in ${path} ${count} times, not once`);
  }
  if (verdicts.size + pending.length === 0) fail('The config has no mutant to run.');

  if (pending.length > 0) {
    const pool: Pool = {
      // The runs side by side share the machine's threads, and leave half of them free.
      run: (mutant, lanes, timeoutMs) => {
        const maxWorkers = Math.max(1, Math.floor(threads / (lanes * 2)));
        return runOnce(dir, { mutant, filters, maxWorkers, timeoutMs });
      },
      say,
      land: (name, verdict) => verdicts.set(name, verdict),
    };
    const timeoutMs = givenTimeout === undefined ? undefined : givenTimeout * 1000;
    const problem = await runMutants(pool, pending, jobs, timeoutMs);
    if (problem !== null) {
      fail(`The control run does not pass, so no mutant can be judged: ${problem}`);
    }
  }

  const named = (verdict: Verdict): string[] =>
    names.filter((name) => verdicts.get(name) === verdict);
  const counts = VERDICTS.map((verdict) => `${named(verdict).length} ${verdict}`);
  say(`\n${counted(verdicts.size)} in ${minutes(Date.now() - started)}: ${counts.join(', ')}`);
  for (const verdict of VERDICTS) {
    if (verdict !== 'caught' && named(verdict).length > 0) {
      say(`${verdict}: ${named(verdict).join(', ')}`);
    }
  }
  process.exit(named('caught').length === verdicts.size ? 0 : 1);
}

// Stopped by hand: the runs in flight end with the runner.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    for (const pid of running) killTree(pid);
    process.exit(130);
  });
}
await main();
