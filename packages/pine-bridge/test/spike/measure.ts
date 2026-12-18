// PT-01's measurements of PineTS 0.13.1 over the corpus (`corpus.ts`): whether each script
// transpiles and runs, how long a full run takes at 1k, 5k and 20k bars, how long an `updateTail`
// takes, how much heap a 20k-bar run keeps, and whether live ticks through `updateTail` end where
// one fresh run over the same bars ends. Seeded candles only, no network.
//
//   node --expose-gc packages/pine-bridge/test/spike/measure.ts [name filter]
//   pnpm exec biome format --write packages/pine-bridge/test/spike
//
// Writes `results.json` (or `results-<filter>.json`) next to this file; prints a Markdown table.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { Context, Indicator, PineTS } from 'pinets';
import { type CorpusScript, loadCorpus } from './corpus.ts';
import { hooked, tail, tailSafe, varKinds } from './hook.ts';
import { SPIKE_TICKER, SpikeProvider } from './provider.ts';

const HOUR_MS = 3_600_000;
const SIZES = [1_000, 5_000, 20_000] as const;
const TICKS = 10;
const APPENDS = 5;
const DRIFT_BARS = 500;

/** What one measured step gave: a time in ms, or the error it stopped with. */
type Timed =
  | { readonly ok: true; readonly ms: number }
  | { readonly ok: false; readonly error: string };

interface ScriptResult {
  readonly group: string;
  readonly name: string;
  readonly transpile: Timed;
  readonly declaration: string | null;
  readonly runs: Record<string, Timed>;
  readonly tick: Timed | null;
  readonly append: Timed | null;
  readonly heapMb20k: number | null;
  readonly warnings: number | null;
  readonly varKinds: string[];
  readonly tailSafe: boolean | null;
  /** Live ticks with PineTS's `updateTail` alone (plots cut, #263): the first difference. */
  readonly driftPlain: string | null;
  /** Live ticks with `ctx.params` restored too (the adapter's rule): the first difference. */
  readonly driftRestored: string | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The heap in use after a full collection, in bytes (`--expose-gc`; 0 without it). */
function heapUsed(): number {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (gc === undefined) return 0;
  gc();
  gc();
  return process.memoryUsage().heapUsed;
}

/**
 * PineTS writes `log.*()` to the console; no caller reads them (docs/pine-ts.md §b), so the spike
 * turns them off for every context, as the adapter does per context.
 */
function silenceLogs(): void {
  const probe = new Context({ marketData: [], source: [] });
  const log = Object.getPrototypeOf(probe.pine.log) as Record<string, unknown>;
  for (const level of ['info', 'warning', 'error']) log[level] = () => undefined;
}

function bars(count: number): Candle[] {
  return syntheticBars(count, { spacingMs: HOUR_MS });
}

function engineOver(provider: SpikeProvider): PineTS {
  const pine = new PineTS(provider, SPIKE_TICKER, provider.timeframe);
  pine.setAlertMode('all');
  pine.setMaxLoops(100_000);
  pine.setFillsOnTickGrid(false);
  return pine;
}

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now();
  const value = await work();
  return { value, ms: performance.now() - start };
}

/** `bar` partway to its close: what a live tick of the forming bar looks like. */
function forming(bar: Candle, part: number): Candle {
  const close = bar.open + (bar.close - bar.open) * part;
  return {
    ...bar,
    closeTime: Number.MAX_SAFE_INTEGER,
    close,
    high: Math.max(bar.open, close),
    low: Math.min(bar.open, close),
    volume: bar.volume * part,
  };
}

/** Every plot's points as JSON, PineTS's own drawing ids left out (they never repeat). */
function pointsOf(ctx: Context): Record<string, string[]> {
  const plots: Record<string, string[]> = {};
  for (const [key, plot] of Object.entries(ctx.plots as Record<string, { data: unknown[] }>)) {
    plots[key] = plot.data.map((point) =>
      JSON.stringify(point, (field, value: unknown) => (field === 'id' ? undefined : value)),
    );
  }
  return plots;
}

/** The first plot whose points differ between two runs, or `null` when they agree. */
function firstDifference(a: Context, b: Context): string | null {
  const left = pointsOf(a);
  const right = pointsOf(b);
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const l = left[key];
    const r = right[key];
    if (l === undefined || r === undefined) return `${key}: in one run only`;
    if (l.length !== r.length) return `${key}: ${l.length} points against ${r.length}`;
    const at = l.findIndex((point, index) => point !== r[index]);
    if (at >= 0) return `${key}: differs at point ${at} of ${l.length}`;
  }
  return null;
}

/**
 * Live ticks against one fresh run: `DRIFT_BARS` closed bars and a forming one, two more ticks of
 * it, its close, then a new closed bar, each brought in with `updateTail` after the plots are cut
 * back (and, with `restore`, `ctx.params` restored); then one fresh run over the final bars.
 * `null` when both runs end with the same plots and drawings.
 */
async function drift(source: string, restore: boolean): Promise<string | null> {
  const all = bars(DRIFT_BARS + 2);
  const next = all[DRIFT_BARS];
  const after = all[DRIFT_BARS + 1];
  if (next === undefined || after === undefined) throw new Error('drift: too few bars');
  const live = [...all.slice(0, DRIFT_BARS), forming(next, 1 / 3)];
  const pine = engineOver(new SpikeProvider(live, '60'));
  const ctx = await pine.runPretranspiled(await hooked(new Indicator(source)));
  const step = async (): Promise<void> => {
    if (restore) {
      await tail(pine, ctx, DRIFT_BARS);
      return;
    }
    for (const [key, plot] of Object.entries(ctx.plots as Record<string, { data: unknown[] }>)) {
      if (!key.startsWith('__') && plot.data.length > DRIFT_BARS) plot.data.length = DRIFT_BARS;
    }
    await pine.updateTail(ctx);
  };
  for (const part of [2 / 3, 1]) {
    live[DRIFT_BARS] = forming(next, part);
    await step();
  }
  live[DRIFT_BARS] = next;
  await step();
  live.push(after);
  await step();
  const fresh = await engineOver(new SpikeProvider([...live], '60')).runPretranspiled(
    await hooked(new Indicator(source)),
  );
  return firstDifference(ctx, fresh);
}

async function attempt(work: () => Promise<string | null>): Promise<string | null> {
  try {
    return await work();
  } catch (error) {
    return `error: ${messageOf(error)}`;
  }
}

/** `updateTail` timings on a 5k-bar run: `TICKS` ticks of the last bar, then `APPENDS` new bars. */
async function tailTimes(source: string): Promise<{ tick: Timed; append: Timed }> {
  const series = bars(5_000 + APPENDS);
  const held = series.slice(0, 5_000);
  const pine = engineOver(new SpikeProvider(held, '60'));
  const ctx = await pine.runPretranspiled(await hooked(new Indicator(source)));
  const last = held[4_999];
  if (last === undefined) throw new Error('no last bar');
  let tick: Timed;
  try {
    let total = 0;
    for (let n = 1; n <= TICKS; n += 1) {
      held[4_999] = forming(last, n / TICKS);
      total += (await timed(() => tail(pine, ctx, 4_999))).ms;
    }
    tick = { ok: true, ms: total / TICKS };
  } catch (error) {
    tick = { ok: false, error: messageOf(error) };
  }
  held[4_999] = last;
  let append: Timed;
  try {
    let total = 0;
    for (let n = 0; n < APPENDS; n += 1) {
      const bar = series[5_000 + n];
      if (bar === undefined) throw new Error('no bar to append');
      const from = held.length - 1;
      held.push(bar);
      total += (await timed(() => tail(pine, ctx, from))).ms;
    }
    append = { ok: true, ms: total / APPENDS };
  } catch (error) {
    append = { ok: false, error: messageOf(error) };
  }
  return { tick, append };
}

async function measure(script: CorpusScript): Promise<ScriptResult> {
  const indicator = new Indicator(script.source);
  let transpile: Timed;
  try {
    const { ms } = await timed(async () => {
      await indicator.resolveImports(null);
      indicator.prepare();
    });
    transpile = { ok: true, ms };
  } catch (error) {
    transpile = { ok: false, error: messageOf(error) };
  }
  const result: ScriptResult = {
    group: script.group,
    name: script.name,
    transpile,
    declaration: transpile.ok ? indicator.getDeclarationType() : null,
    runs: {},
    tick: null,
    append: null,
    heapMb20k: null,
    warnings: null,
    varKinds: [],
    tailSafe: null,
    driftPlain: null,
    driftRestored: null,
  };
  if (!transpile.ok) return result;
  const runs: Record<string, Timed> = {};
  let heapMb20k: number | null = null;
  let warnings: number | null = null;
  let kinds: string[] = [];
  let safe: boolean | null = null;
  for (const size of SIZES) {
    const pine = engineOver(new SpikeProvider(bars(size), '60'));
    const before = size === 20_000 ? heapUsed() : 0;
    try {
      const { value: ctx, ms } = await timed((): Promise<Context> => pine.run(indicator));
      runs[size] = { ok: true, ms };
      if (size === 20_000) {
        heapMb20k = (heapUsed() - before) / 2 ** 20;
        warnings = ctx.warnings.length;
      }
      if (size === 1_000) {
        kinds = [...varKinds(ctx)].sort();
        safe = tailSafe(ctx);
      }
    } catch (error) {
      runs[size] = { ok: false, error: messageOf(error) };
    }
  }
  let tick: Timed | null = null;
  let append: Timed | null = null;
  try {
    ({ tick, append } = await tailTimes(script.source));
  } catch (error) {
    tick = { ok: false, error: messageOf(error) };
  }
  return {
    ...result,
    runs,
    tick,
    append,
    heapMb20k,
    warnings,
    varKinds: kinds,
    tailSafe: safe,
    driftPlain: await attempt(() => drift(script.source, false)),
    driftRestored: await attempt(() => drift(script.source, true)),
  };
}

function cell(value: Timed | null | undefined, digits = 0): string {
  if (value === null || value === undefined) return '–';
  return value.ok ? value.ms.toFixed(digits) : 'error';
}

function same(difference: string | null): string {
  return difference === null ? 'yes' : `no: ${difference}`;
}

silenceLogs();
const filter = process.argv[2];
const corpus = (await loadCorpus()).filter(
  (script) => filter === undefined || script.name.includes(filter),
);
const results: ScriptResult[] = [];
for (const script of corpus) results.push(await measure(script));
writeFileSync(
  join(import.meta.dirname, filter === undefined ? 'results.json' : `results-${filter}.json`),
  `${JSON.stringify(results, null, 2)}\n`,
);
const header = [
  '| Group | Script | Transpile | 1k | 5k | 20k | Tick | Append | Heap MB | var holds | Live = fresh (plain) | Live = fresh (params restored) |',
  '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |',
];
const rows = results.map((r) =>
  [
    '',
    r.group,
    r.name,
    cell(r.transpile),
    cell(r.runs[1_000]),
    cell(r.runs[5_000]),
    cell(r.runs[20_000]),
    cell(r.tick, 2),
    cell(r.append, 2),
    r.heapMb20k === null ? '–' : r.heapMb20k.toFixed(1),
    r.varKinds.filter((kind) => kind !== 'value').join(', ') || '–',
    same(r.driftPlain),
    same(r.driftRestored),
    '',
  ]
    .join(' | ')
    .trim(),
);
const errors = results.flatMap((r) => {
  const steps: [string, Timed | null | undefined][] = [
    ['transpile', r.transpile],
    ...Object.entries(r.runs),
    ['tick', r.tick],
    ['append', r.append],
  ];
  return steps
    .filter((entry): entry is [string, { ok: false; error: string }] => entry[1]?.ok === false)
    .map(([step, failed]) => `- ${r.group}/${r.name} (${step}): ${failed.error}`);
});
process.stdout.write(`${[...header, ...rows, '', ...errors].join('\n')}\n`);
