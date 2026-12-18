// The parity harness: runs the same Pine scripts through two engines on identical candles and
// writes where they differ. The move from pine.wasm to PineTS was measured with it
// (docs/pine-ts-parity.md).
//
// Usage: node tools/pine-parity/run.ts --a <engine> --b <engine> --out <dir>
//          [--bars 500] [--seed N] [--timeout SECONDS] <script files or folders…>
//
//   --a, --b     the engines compared, by their name in engines.ts
//   --out        where parity.json and parity.md are written
//   --bars       closed hourly bars before the live steps (default 500)
//   --seed       omitted, the bars are DegenView's corpus walk (syntheticBars); with N, another
//                deterministic walk: testkit's per-symbol walk of the symbol SEED:N
//   --timeout    how long one script may take on one engine (default 60 s)
//
// Folders are read for `.pine` files at any depth; a script's group is its folder's name. Each
// script is compiled, then run with default inputs through the steps of `engine.test.ts`, on a
// fresh engine of each side, so a crash or a hang stays with its script and the run goes on. A
// hang is caught only where the engine yields: a single bar that never does blocks the process,
// and is stopped by the engine's own deadline (PineTS's per-bar one, docs/pine-ts.md §i).
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fixed } from '@md/core/format';
import { createLibrarySource, titleOf } from '@md/pine-bridge/data';
import { PineOutputStore } from '@md/pine-bridge/output-store';
import { CHART_THEME_DARK, type InstanceSpec, type PineEngine } from '@md/protocol/pine';
import type { CompileRecord, EngineRecord, Outcome, StepRecord, StopPoint } from './compare.ts';
import {
  ENGINES,
  type EngineFactory,
  type EngineName,
  type EngineSources,
  isEngineName,
} from './engines.ts';
import { PARITY_SYMBOL, type ParityFeed, parityFeed } from './feed.ts';
import {
  type ParityReport,
  parityReport,
  renderMarkdown,
  type ScriptInput,
  scriptReport,
} from './report.ts';

/** The default closed bars before the live steps, and the default time limit per script. */
export const DEFAULT_BARS = 500;
export const DEFAULT_TIMEOUT_MS = 60_000;

const FEED = 'chart';
const INSTANCE = 'script';

/** A timer the time limit waits on; `cancel` lets the process end once the work is done. */
export interface Timer {
  readonly elapsed: Promise<void>;
  cancel(): void;
}

/** How the harness keeps time: a monotonic clock for durations and timers for the limit. */
export interface Clock {
  now(): number;
  wait(ms: number): Timer;
}

export const SYSTEM_CLOCK: Clock = {
  now: () => performance.now(),
  wait: (ms) => {
    let handle: ReturnType<typeof setTimeout> | undefined;
    const elapsed = new Promise<void>((done) => {
      handle = setTimeout(done, ms);
    });
    return { elapsed, cancel: () => clearTimeout(handle) };
  },
};

/** One side of the comparison: the engine's name in the report and how to make one. */
export interface Side {
  readonly name: string;
  readonly factory: EngineFactory;
}

export interface ParityOptions {
  readonly a: Side;
  readonly b: Side;
  readonly scripts: readonly ScriptInput[];
  readonly bars?: number;
  readonly seed?: number | null;
  readonly timeoutMs?: number;
  readonly clock?: Clock;
  /** Run the first script once on each side before the timed runs; default `true`. */
  readonly warmUp?: boolean;
}

type Bounded<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'threw' | 'timeout'; readonly message: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs `work` until `deadline`; a throw or the deadline becomes a value, never an exception. */
async function bounded<T>(
  work: () => Promise<T>,
  deadline: number,
  clock: Clock,
): Promise<Bounded<T>> {
  const remaining = deadline - clock.now();
  if (remaining <= 0) return { kind: 'timeout', message: 'the time limit had run out' };
  const timer = clock.wait(remaining);
  const settled = (async () => work())().then(
    (value): Bounded<T> => ({ kind: 'done', value }),
    (error: unknown): Bounded<T> => ({ kind: 'threw', message: messageOf(error) }),
  );
  const timedOut = timer.elapsed.then(
    (): Bounded<T> => ({ kind: 'timeout', message: 'no answer within the time limit' }),
  );
  try {
    return await Promise.race([settled, timedOut]);
  } finally {
    timer.cancel();
  }
}

function stopped(
  failure: { readonly kind: 'threw' | 'timeout'; readonly message: string },
  at: StopPoint,
): Outcome {
  return { kind: failure.kind, at, message: failure.message };
}

function spec(source: string): InstanceSpec {
  return {
    feed: FEED,
    source,
    inputs: {},
    theme: CHART_THEME_DARK,
    alertMode: true,
    logs: false,
    styleOverrides: {},
    visibleRange: null,
  };
}

/** What one engine does with one script: compile, then the feed, the instance and every step. */
export async function recordEngine(
  factory: EngineFactory,
  sources: EngineSources,
  source: string,
  feed: ParityFeed,
  timeoutMs: number,
  clock: Clock,
): Promise<EngineRecord> {
  const deadline = clock.now() + timeoutMs;
  const made = await bounded(async () => factory(sources), deadline, clock);
  if (made.kind !== 'done') {
    const compile: CompileRecord = { kind: made.kind, message: made.message };
    return { compile, outcome: stopped(made, 'feed'), steps: [], compileMs: 0, runMs: 0 };
  }
  const engine: PineEngine = made.value;

  const compileStart = clock.now();
  const compiled = await bounded(() => engine.compile(source), deadline, clock);
  const compileMs = clock.now() - compileStart;
  const compile: CompileRecord =
    compiled.kind === 'done'
      ? {
          kind: 'compiled',
          ok: !compiled.value.diagnostics.some((d) => d.severity === 'error'),
          codes: compiled.value.diagnostics.map((d) => d.code),
        }
      : { kind: compiled.kind, message: compiled.message };

  const runStart = clock.now();
  const steps: StepRecord[] = [];
  const finish = (outcome: Outcome): EngineRecord => ({
    compile,
    outcome,
    steps,
    compileMs,
    runMs: clock.now() - runStart,
  });

  const fed = await bounded(
    () => engine.createFeed(FEED, PARITY_SYMBOL, feed.history),
    deadline,
    clock,
  );
  if (fed.kind !== 'done') return finish(stopped(fed, 'feed'));
  const created = await bounded(
    () => engine.createInstance(INSTANCE, spec(source)),
    deadline,
    clock,
  );
  if (created.kind !== 'done') return finish(stopped(created, 'create'));
  if (created.value.kind === 'invalid') {
    return finish({ kind: 'invalid', code: created.value.diagnostic.code });
  }

  const store = new PineOutputStore();
  for (const plan of feed.steps) {
    const { splice } = plan;
    if (splice !== null) {
      const spliced = await bounded(
        () => engine.spliceFeed(FEED, splice.from, splice.bars),
        deadline,
        clock,
      );
      if (spliced.kind !== 'done') return finish(stopped(spliced, plan.step));
    }
    const ran = await bounded(
      async (): Promise<StepRecord> => {
        const result = await engine.run(INSTANCE, { nowMs: plan.nowMs });
        if (result.kind === 'failed') {
          return {
            step: plan.step,
            result: { kind: 'failed', code: result.failure.code, message: result.failure.message },
            output: store.output === null ? null : structuredClone(store.output),
            alerts: [],
          };
        }
        const applied = store.apply(result.delta);
        return {
          step: plan.step,
          result: {
            kind: 'output',
            error:
              result.error === null
                ? null
                : { code: result.error.code, message: result.error.message },
            rebuilt: result.rebuilt,
            inSync: applied.kind === 'applied',
          },
          // The store changes its snapshot in place: each step keeps a copy of its own.
          output: store.output === null ? null : structuredClone(store.output),
          alerts: result.alerts,
        };
      },
      deadline,
      clock,
    );
    if (ran.kind !== 'done') return finish(stopped(ran, plan.step));
    steps.push(ran.value);
  }
  return finish({ kind: 'ran' });
}

/** The libraries among the scripts, which an `import` resolves as the app resolves saved ones. */
function librarySources(scripts: readonly ScriptInput[]): EngineSources['libraries'] {
  const entries = scripts.map((script) => ({
    name: script.name,
    kind: titleOf(script.source) === null ? ('indicator' as const) : ('library' as const),
    source: script.source,
  }));
  return createLibrarySource({ list: () => entries });
}

/** Runs every script through both engines and compares them. */
export async function runParity(options: ParityOptions): Promise<ParityReport> {
  const bars = options.bars ?? DEFAULT_BARS;
  const seed = options.seed ?? null;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const clock = options.clock ?? SYSTEM_CLOCK;
  const feed = parityFeed(bars, seed);
  const sources: EngineSources = {
    security: feed.security,
    libraries: librarySources(options.scripts),
  };
  // The first script runs once on each side untimed, so neither engine's first timed script pays
  // for warming up (the module's first instance, the JIT).
  const first = options.scripts[0];
  if (first !== undefined && options.warmUp !== false) {
    for (const { factory } of [options.a, options.b]) {
      await recordEngine(factory, sources, first.source, feed, timeoutMs, clock);
    }
  }
  const reports = [];
  for (const script of options.scripts) {
    const a = await recordEngine(options.a.factory, sources, script.source, feed, timeoutMs, clock);
    const b = await recordEngine(options.b.factory, sources, script.source, feed, timeoutMs, clock);
    reports.push(scriptReport(script, a, b));
  }
  return parityReport({ engines: { a: options.a.name, b: options.b.name }, bars, seed }, reports);
}

// MARK: The command line

const USAGE =
  'usage: node tools/pine-parity/run.ts --a <engine> --b <engine> --out <dir> [--bars 500] ' +
  '[--seed N] [--timeout SECONDS] <script files or folders…>';

/** What the command line asks for. */
export interface Command {
  readonly a: EngineName;
  readonly b: EngineName;
  readonly out: string;
  readonly bars: number;
  readonly seed: number | null;
  readonly timeoutMs: number;
  readonly paths: readonly string[];
}

/** Reads the arguments; a message for the user when they do not make a command. */
export function parseCommand(args: readonly string[]): Command | { readonly error: string } {
  const values = new Map<string, string>();
  const paths: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (!arg.startsWith('--')) {
      paths.push(arg);
      continue;
    }
    const value = args[index + 1];
    if (!['--a', '--b', '--out', '--bars', '--seed', '--timeout'].includes(arg)) {
      return { error: `Unknown option ${arg}.\n${USAGE}` };
    }
    if (value === undefined) return { error: `${arg} needs a value.\n${USAGE}` };
    values.set(arg, value);
    index += 1;
  }
  const a = values.get('--a');
  const b = values.get('--b');
  const out = values.get('--out');
  if (a === undefined || b === undefined || out === undefined || paths.length === 0) {
    return { error: USAGE };
  }
  if (!isEngineName(a) || !isEngineName(b)) {
    const name = isEngineName(a) ? b : a;
    return {
      error: `No engine is named ${name}. The engines: ${Object.keys(ENGINES).join(', ')}.`,
    };
  }
  const bad = ['--bars', '--seed', '--timeout'].find((option) => {
    const text = values.get(option);
    return text !== undefined && !/^\d+$/.test(text);
  });
  if (bad !== undefined) return { error: `${bad} takes a whole number.\n${USAGE}` };
  const number = (option: string): number | null => {
    const text = values.get(option);
    return text === undefined ? null : Number(text);
  };
  const bars = number('--bars') ?? DEFAULT_BARS;
  const timeout = number('--timeout');
  if (bars === 0 || timeout === 0)
    return { error: `--bars and --timeout take 1 or more.\n${USAGE}` };
  return {
    a,
    b,
    out,
    bars,
    seed: number('--seed'),
    timeoutMs: timeout === null ? DEFAULT_TIMEOUT_MS : timeout * 1000,
    paths,
  };
}

function pineFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .sort((x, y) => x.name.localeCompare(y.name))
    .flatMap((entry) => {
      const inner = join(path, entry.name);
      if (entry.isDirectory()) return pineFiles(inner);
      return extname(entry.name) === '.pine' ? [inner] : [];
    });
}

/** The scripts of the given files and folders, named by file and grouped by folder. */
export function readScripts(paths: readonly string[]): ScriptInput[] {
  return paths.flatMap(pineFiles).map((file) => ({
    name: basename(file, '.pine'),
    group: basename(dirname(resolve(file))),
    source: readFileSync(file, 'utf8'),
  }));
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

async function main(): Promise<void> {
  const command = parseCommand(process.argv.slice(2));
  if ('error' in command) fail(command.error);
  let scripts: ScriptInput[];
  try {
    scripts = readScripts(command.paths);
  } catch (error) {
    fail(`The scripts cannot be read: ${messageOf(error)}`);
  }
  if (scripts.length === 0) fail(`No .pine file is in ${command.paths.join(', ')}.`);
  const began = SYSTEM_CLOCK.now();
  const report = await runParity({
    a: { name: command.a, factory: ENGINES[command.a] },
    b: { name: command.b, factory: ENGINES[command.b] },
    scripts,
    bars: command.bars,
    seed: command.seed,
    timeoutMs: command.timeoutMs,
  });
  mkdirSync(command.out, { recursive: true });
  writeFileSync(join(command.out, 'parity.json'), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(command.out, 'parity.md'), renderMarkdown(report));
  const { totals } = report;
  const seconds = fixed((SYSTEM_CLOCK.now() - began) / 1000, 1);
  process.stdout.write(
    `${command.a} against ${command.b}: ${totals.scripts} scripts, ${totals.same} the same, ` +
      `${totals.differing} differing (${totals.unexplained} not in §5), in ${seconds} s. ` +
      `${join(command.out, 'parity.md')}\n`,
  );
}

if (import.meta.main) await main();
