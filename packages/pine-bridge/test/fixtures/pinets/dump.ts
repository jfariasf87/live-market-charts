// Writes the raw PineTS 0.13.1 run of each script behind the protocol fixtures
// (`packages/protocol/test/fixtures/pine/runs`), one JSON file per script, so the adapter's mapping
// tasks (docs/pine-ts.md §e–§g) map from what PineTS really produces. The bars and steps are
// the Rust engine's `dump_fixtures` example's (removed in F-01): 150 history bars of the corpus walk at one-hour
// spacing, three ticks of the next bar (the second repeated a millisecond later), its close, and one
// more closed bar. Each step is one fresh run over that step's bars with `Date.now` pinned to the
// step's clock; `final` is the whole context of the last step, which the fixtures' `snapshot` is.
//
//   node packages/pine-bridge/test/fixtures/pinets/dump.ts
//   pnpm exec biome format --write packages/pine-bridge/test/fixtures/pinets
//
// JSON cannot hold every number: a non-finite number is written `{"$num":"NaN"}` (or `Infinity`,
// `-Infinity`), `undefined` object fields are left out and `undefined` array items are `null`.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { Context, Indicator, PineTS } from 'pinets';
import { fixtureScripts } from '../../spike/corpus.ts';
import { SPIKE_TICKER, SpikeProvider } from '../../spike/provider.ts';

const START_SPACING_MS = 3_600_000;
const HISTORY = 150;
const TICKS = 3;
const MINUTE_MS = 60_000;
const PINETS_VERSION = '0.13.1';

/** One step of the fixture run: the bars the chart holds, and the wall clock. */
interface Step {
  readonly label: string;
  readonly bars: readonly Candle[];
  readonly nowMs: number;
}

/** `bar` at `tick` of `TICKS`: its close part of the way from the open, its close time unknown. */
function forming(bar: Candle, tick: number): Candle {
  const close = bar.open + ((bar.close - bar.open) * tick) / TICKS;
  return {
    ...bar,
    closeTime: Number.MAX_SAFE_INTEGER,
    high: Math.max(bar.open, close),
    low: Math.min(bar.open, close),
    close,
    volume: (bar.volume * tick) / TICKS,
  };
}

/** The steps of `dump_fixtures.rs`'s `record`, over `bars` (`HISTORY + 2` of them). */
function steps(bars: readonly Candle[]): Step[] {
  const history = bars.slice(0, HISTORY);
  const next = bars[HISTORY];
  const after = bars[HISTORY + 1];
  if (next === undefined || after === undefined) throw new Error('the dump needs HISTORY + 2 bars');
  const out: Step[] = [{ label: 'history', bars: history, nowMs: next.openTime }];
  for (let tick = 1; tick <= TICKS; tick += 1) {
    const chart = [...history, forming(next, tick)];
    const nowMs = next.openTime + tick * MINUTE_MS;
    out.push({ label: `tick ${tick}`, bars: chart, nowMs });
    if (tick === 2) out.push({ label: 'tick 2 again', bars: chart, nowMs: nowMs + 1 });
  }
  out.push({ label: 'close', bars: bars.slice(0, HISTORY + 1), nowMs: next.closeTime });
  out.push({ label: 'next bar', bars: bars.slice(0, HISTORY + 2), nowMs: after.closeTime });
  return out;
}

/** A JSON replacer that keeps non-finite numbers apart from `null`. */
function exact(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && !Number.isFinite(value)) return { $num: String(value) };
  return value;
}

/** Runs `source` over `step` with the clock pinned, as the adapter's isolated runner pins it. */
async function runStep(source: string, step: Step): Promise<Context> {
  const realNow = Date.now;
  Date.now = () => step.nowMs;
  try {
    const pine = new PineTS(new SpikeProvider([...step.bars], '60'), SPIKE_TICKER, '60');
    pine.setAlertMode('all');
    pine.setMaxLoops(100_000);
    pine.setFillsOnTickGrid(false);
    return await pine.run(new Indicator(source));
  } finally {
    Date.now = realNow;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** PineTS writes `log.*()` to the console; the dump turns them off for every context. */
function silenceLogs(): void {
  const probe = new Context({ marketData: [], source: [] });
  const log = Object.getPrototypeOf(probe.pine.log) as Record<string, unknown>;
  for (const level of ['info', 'warning', 'error']) log[level] = () => undefined;
}

silenceLogs();
const outDir = import.meta.dirname;
// Only the fixture scripts are dumped again. The 20 bundled runs were recorded from DegenView's
// indicators, which originals have replaced under the same names: those dumps stay as they are,
// paired with the runs `packages/protocol/test/fixtures/pine/runs` recorded from the same scripts.
const scripts = fixtureScripts().filter((script) => script.group === 'fixture');
for (const script of scripts) {
  rmSync(join(outDir, `${script.name}.json`), { force: true });
}
const bars = syntheticBars(HISTORY + 2, { spacingMs: START_SPACING_MS });
for (const script of scripts) {
  const indicator = new Indicator(script.source);
  const runs: Record<string, unknown>[] = [];
  let final: Context | null = null;
  for (const step of steps(bars)) {
    try {
      const ctx = await runStep(script.source, step);
      runs.push({
        label: step.label,
        bars: step.bars.length,
        nowMs: step.nowMs,
        error: null,
        alerts: ctx.alerts,
      });
      final = ctx;
    } catch (error) {
      runs.push({
        label: step.label,
        bars: step.bars.length,
        nowMs: step.nowMs,
        error: messageOf(error),
      });
      final = null;
    }
  }
  const dump = {
    script: script.name,
    pinets: PINETS_VERSION,
    bars: { count: bars.length, spacingMs: START_SPACING_MS, walk: 'syntheticBars' },
    declarationType: indicator.getDeclarationType(),
    inputsMeta: indicator.getInputsMeta(),
    steps: runs,
    final:
      final === null
        ? null
        : {
            pineVersion: final.pineVersion,
            length: final.length,
            indicator: final.indicator,
            plots: final.plots,
            strategy: final.strategy ?? null,
            alerts: final.alerts,
            warnings: final.warnings,
          },
  };
  const text = `${JSON.stringify(dump, exact)}\n`;
  writeFileSync(join(outDir, `${script.name}.json`), text);
  process.stdout.write(`${script.name.padEnd(26)} ${String(text.length).padStart(8)} bytes\n`);
}
