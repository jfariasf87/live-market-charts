// A prototype of the adapter's live and alert rules (docs/pine-ts.md §f, §h), checked against
// DegenView's own run of the same steps: `packages/protocol/test/fixtures/pine/runs/
// logs-and-alerts.json`'s `alerts`. Each step is decided as DegenView's `ExecutionController`
// decides it (rebuild, a tick or close of the live bar, a new bar), run as one full PineTS run with
// the bar state the hook installs, and its realtime events are taken from `ctx.alerts`.
//
//   node packages/pine-bridge/test/spike/alerts.ts
//
// Prints the events side by side and exits non-zero when they differ.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { type Context, Indicator, PineTS } from 'pinets';
import { REPO_ROOT } from './corpus.ts';
import { SPIKE_TICKER, SpikeProvider } from './provider.ts';

const HISTORY = 150;
const TICKS = 3;
const MINUTE_MS = 60_000;

/** What one update is, as `ExecutionController::update` decides it. */
type Update =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'rebuild';
      /** The forming bar's index: a rebuild runs it as a realtime tick, as DegenView's does. */
      readonly emit: ReadonlySet<number>;
      readonly live: number | null;
    }
  | {
      readonly kind: 'incremental';
      /** Bars whose executions in this update are realtime (and so notify). */
      readonly emit: ReadonlySet<number>;
      /** The live bar after the update, by open time; `null` when none is forming. */
      readonly live: number | null;
      /** Open times re-executed in this update that were executed live before it. */
      readonly seen: ReadonlySet<number>;
    };

interface Event {
  readonly bar: number;
  readonly time: number;
  readonly message: string;
  readonly frequency: string;
  readonly isRealtime: boolean;
  readonly isConfirmed: boolean;
}

function closed(bar: Candle, nowMs: number): boolean {
  return bar.closeTime <= nowMs;
}

function sameBar(a: Candle | undefined, b: Candle | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.openTime === b.openTime &&
    a.closeTime === b.closeTime &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.volume === b.volume
  );
}

function samePrefix(a: readonly Candle[], b: readonly Candle[], length: number): boolean {
  for (let index = 0; index < length; index += 1) {
    if (!sameBar(a[index], b[index])) return false;
  }
  return true;
}

/** The instance state the rules keep between updates (`ExecutionController`'s fields). */
class LiveRules {
  bars: Candle[] = [];
  /** `live_open_time`. */
  live: number | null = null;
  /** Open times of every bar executed as realtime since the last rebuild. */
  readonly realtime = new Set<number>();

  /** `can_apply_incrementally`. */
  #incremental(next: readonly Candle[]): boolean {
    const old = this.bars;
    const oldLast = old.at(-1);
    const newLast = next.at(-1);
    if (oldLast === undefined || newLast === undefined) return false;
    if (oldLast.openTime === newLast.openTime) {
      return (
        old.length === next.length &&
        samePrefix(old, next, old.length - 1) &&
        this.live === oldLast.openTime
      );
    }
    return (
      next.length === old.length + 1 &&
      samePrefix(old, next, old.length - 1) &&
      next[next.length - 2]?.openTime === oldLast.openTime &&
      (this.live === oldLast.openTime || sameBar(next[next.length - 2], oldLast))
    );
  }

  /** `update`'s decision for `next` at `nowMs`; the state moves on as DegenView's does. */
  decide(next: Candle[], nowMs: number): Update {
    const last = next.at(-1);
    const liveClosed = this.live !== null && last !== undefined && closed(last, nowMs);
    const unchanged = this.bars.length === next.length && samePrefix(this.bars, next, next.length);
    if (unchanged && !liveClosed) return { kind: 'none' };
    if (last === undefined || this.bars.length === 0 || !this.#incremental(next)) {
      this.realtime.clear();
      this.live = last !== undefined && !closed(last, nowMs) ? last.openTime : null;
      if (this.live !== null) this.realtime.add(this.live);
      this.bars = next;
      const emit = new Set<number>(this.live === null ? [] : [next.length - 1]);
      return { kind: 'rebuild', emit, live: this.live };
    }
    const oldLast = this.bars.at(-1);
    const emit = new Set<number>();
    const seen = new Set<number>();
    if (oldLast !== undefined && oldLast.openTime === last.openTime) {
      emit.add(next.length - 1);
      seen.add(last.openTime);
      if (closed(last, nowMs)) this.live = null;
    } else {
      if (oldLast !== undefined && this.live === oldLast.openTime) {
        emit.add(next.length - 2);
        seen.add(oldLast.openTime);
        this.live = null;
      }
      if (!closed(last, nowMs)) {
        emit.add(next.length - 1);
        this.live = last.openTime;
        this.realtime.add(last.openTime);
      }
    }
    this.bars = next;
    return { kind: 'incremental', emit, live: this.live, seen };
  }
}

/** The `barstate` the hook puts in place of PineTS's: DegenView's flags for each bar. */
function barState(ctx: Context, rules: LiveRules, seen: ReadonlySet<number>, nowMs: number) {
  const bar = (): Candle => (ctx.marketData as Candle[])[ctx.idx] as Candle;
  const realtime = (): boolean => rules.realtime.has(bar().openTime);
  const firstRealtime = (ctx.marketData as Candle[]).findIndex((candle) =>
    rules.realtime.has(candle.openTime),
  );
  return {
    get isfirst() {
      return ctx.idx === 0;
    },
    get islast() {
      return ctx.idx === ctx.length - 1;
    },
    get isrealtime() {
      return realtime();
    },
    get ishistory() {
      return !realtime();
    },
    get isconfirmed() {
      return !realtime() || closed(bar(), nowMs);
    },
    get isnew() {
      return !seen.has(bar().openTime);
    },
    get islastconfirmedhistory() {
      if (realtime()) return false;
      return firstRealtime < 0 ? ctx.idx === ctx.length - 1 : ctx.idx === firstRealtime - 1;
    },
    setLive() {},
  };
}

/** One full run of `source` over `bars`, the hook installing `barState` on every bar's start. */
async function run(
  source: string,
  bars: Candle[],
  rules: LiveRules,
  seen: ReadonlySet<number>,
  nowMs: number,
): Promise<Context> {
  const indicator = new Indicator(source);
  await indicator.resolveImports(null);
  const inner = indicator.prepare().fn as (ctx: Context) => unknown;
  const wrapped = (ctx: Context): unknown => {
    if (ctx.idx === 0 && !ctx.isSecondaryContext) {
      (ctx.pine as Record<string, unknown>).barstate = barState(ctx, rules, seen, nowMs);
      const log = ctx.pine.log as Record<string, unknown>;
      for (const level of ['info', 'warning', 'error']) log[level] = () => undefined;
    }
    return inner(ctx);
  };
  Object.assign(wrapped, { _pineVersion: (inner as { _pineVersion?: unknown })._pineVersion });
  const pine = new PineTS(new SpikeProvider([...bars], '60'), SPIKE_TICKER, '60');
  pine.setAlertMode('all');
  return pine.runPretranspiled(wrapped);
}

interface PineTsAlert {
  readonly type: string;
  readonly id: string;
  readonly message: string;
  readonly title?: string;
  readonly freq?: string;
  readonly bar_index: number;
  readonly time: number;
}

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

const source = readFileSync(
  join(
    REPO_ROOT,
    'packages',
    'protocol',
    'test',
    'fixtures',
    'pine',
    'scripts',
    'logs-and-alerts.pine',
  ),
  'utf8',
);
const fixture = JSON.parse(
  readFileSync(
    join(
      REPO_ROOT,
      'packages',
      'protocol',
      'test',
      'fixtures',
      'pine',
      'runs',
      'logs-and-alerts.json',
    ),
    'utf8',
  ),
) as { alerts: Event[] };

const bars = syntheticBars(HISTORY + 2, { spacingMs: 3_600_000 });
const next = bars[HISTORY];
const after = bars[HISTORY + 1];
if (next === undefined || after === undefined) throw new Error('too few bars');
const history = bars.slice(0, HISTORY);
const steps: { bars: Candle[]; nowMs: number }[] = [{ bars: history, nowMs: next.openTime }];
for (let tick = 1; tick <= TICKS; tick += 1) {
  const chart = [...history, forming(next, tick)];
  const nowMs = next.openTime + tick * MINUTE_MS;
  steps.push({ bars: chart, nowMs });
  if (tick === 2) steps.push({ bars: chart, nowMs: nowMs + 1 });
}
steps.push({ bars: bars.slice(0, HISTORY + 1), nowMs: next.closeTime });
steps.push({ bars: bars.slice(0, HISTORY + 2), nowMs: after.closeTime });

const rules = new LiveRules();
/** Once-per-bar and once-per-bar-close events already handed over: `site|openTime|frequency`. */
const ledger = new Set<string>();
const events: Event[] = [];
for (const step of steps) {
  const update = rules.decide(step.bars, step.nowMs);
  if (update.kind === 'none') continue;
  if (update.kind === 'rebuild') ledger.clear();
  const seen = update.kind === 'incremental' ? update.seen : new Set<number>();
  const ctx = await run(source, step.bars, rules, seen, step.nowMs);
  for (const alert of ctx.alerts as PineTsAlert[]) {
    if (!update.emit.has(alert.bar_index)) continue;
    const frequency = alert.type === 'alertcondition' ? 'all' : (alert.freq ?? 'once_per_bar');
    const bar = step.bars[alert.bar_index];
    if (bar === undefined) continue;
    if (frequency !== 'all') {
      const key = `${alert.id}|${bar.openTime}|${frequency}`;
      if (ledger.has(key)) continue;
      ledger.add(key);
    }
    // A rebuild's events are `rebuilt`: routers drop them, the ledger keeps them.
    if (update.kind === 'rebuild') continue;
    events.push({
      bar: alert.bar_index,
      time: alert.time,
      message:
        alert.type === 'alertcondition' ? alert.message || (alert.title ?? '') : alert.message,
      frequency,
      isRealtime: true,
      isConfirmed: closed(bar, step.nowMs),
    });
  }
}

const strip = (event: Event): Event => ({
  bar: event.bar,
  time: event.time,
  message: event.message,
  frequency: event.frequency,
  isRealtime: event.isRealtime,
  isConfirmed: event.isConfirmed,
});
const want = fixture.alerts.map(strip).map((event) => JSON.stringify(event));
const got = events.map(strip).map((event) => JSON.stringify(event));
const rows = Math.max(want.length, got.length);
let same = want.length === got.length;
for (let row = 0; row < rows; row += 1) {
  const match = want[row] === got[row];
  same &&= match;
  process.stdout.write(
    `${match ? '  ' : '≠ '}degenview ${want[row] ?? '–'}\n  pinets    ${got[row] ?? '–'}\n`,
  );
}
process.stdout.write(same ? 'The events match.\n' : 'The events differ.\n');
process.exitCode = same ? 0 : 1;
