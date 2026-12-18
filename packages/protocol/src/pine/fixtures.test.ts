// The runs the Rust engine's `dump_fixtures` example wrote from its own DTOs, and the API sessions
// its `api_fixtures` test recorded (both removed with the engine in F-01), parsed with their schemas made
// strict all the way down: a key the protocol does not name fails, and every refinement still holds.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AlertCallSite, PineAlertEvent } from './alerts.ts';
import { OUTPUT_KINDS, OutputDelta, type OutputKind } from './delta.ts';
import {
  ENGINE_FAULT_KINDS,
  ENGINE_OPS,
  EngineFault,
  type EngineOpName,
  InstanceRunResponse,
} from './engine.ts';
import { LogBatch } from './logs.ts';
import { PineOutputSnapshot } from './outputs.ts';

declare global {
  interface ImportMeta {
    /** Vite's glob import, which Vitest expands when it loads this file. */
    glob(pattern: string, options: { eager: true; import: 'default' }): Record<string, unknown>;
  }
}

/** `schema` with every object in it strict (unknown keys fail), its refinements kept. */
function strict<T extends z.core.$ZodType>(schema: T): T {
  if (schema instanceof z.ZodObject) {
    const shape: Record<string, z.core.$ZodType> = {};
    for (const [key, value] of Object.entries(schema.shape)) shape[key] = strict(value);
    return schema.clone({ ...schema.def, shape, catchall: z.never() }) as unknown as T;
  }
  if (schema instanceof z.ZodArray) {
    return schema.clone({ ...schema.def, element: strict(schema.element) }) as unknown as T;
  }
  if (schema instanceof z.ZodNullable) {
    return schema.clone({ ...schema.def, innerType: strict(schema.unwrap()) }) as unknown as T;
  }
  if (schema instanceof z.ZodUnion) {
    const options = schema.options.map((option) => strict(option));
    return schema.clone({ ...schema.def, options }) as unknown as T;
  }
  if (schema instanceof z.ZodRecord) {
    return schema.clone({ ...schema.def, valueType: strict(schema.valueType) }) as unknown as T;
  }
  return schema;
}

/** One script's run: what an instance emitted and the output those deltas reach. */
const Run = z.strictObject({
  script: z.string(),
  deltas: z.array(strict(OutputDelta)).min(1),
  snapshot: strict(PineOutputSnapshot),
  logs: z.array(strict(LogBatch)),
  alerts: z.array(strict(PineAlertEvent)),
  alertCallSites: z.array(strict(AlertCallSite)),
});

const files = import.meta.glob('../../test/fixtures/pine/runs/*.json', {
  eager: true,
  import: 'default',
});
const runs = Object.entries(files).map(([path, fixture]) => ({
  name: path.slice(path.lastIndexOf('/') + 1, -'.json'.length),
  fixture,
}));

/** The scripts the dump runs: the 20 bundled indicators, then ours. */
const SCRIPTS = [
  'adx-dmi',
  'aroon',
  'atr',
  'awesome-oscillator',
  'boxes',
  'breakouts',
  'cci',
  'chaikin-money-flow',
  'donchian-channels',
  'heatmap',
  'ichimoku-cloud',
  'keltner-channels',
  'labels',
  'levels',
  'linear-regression-bands',
  'linefills',
  'lines',
  'logs-and-alerts',
  'macd',
  'money-flow-index',
  'moving-average-ribbon',
  'obv',
  'parabolic-sar',
  'polylines',
  'series-kinds',
  'stochastic',
  'stochastic-rsi',
  'strategy',
  'table',
  'timed',
  'vwap',
  'williams-fractals',
  'williams-r',
];

/** The snapshot list that holds each kind of output. */
const LIST_KINDS = {
  plots: 'plot',
  markers: 'marker',
  arrows: 'arrow',
  backgrounds: 'background',
  barColors: 'bar_color',
  fills: 'fill',
  candles: 'candle',
  hlines: 'hline',
  lines: 'line',
  labels: 'label',
  boxes: 'box',
  tables: 'table',
  linefills: 'linefill',
  polylines: 'polyline',
} as const satisfies Record<string, OutputKind>;

/** The keys a strict parse of `run` reports as unknown, looking inside union branches too. */
function unrecognized(run: unknown): string[] {
  const keys = (issues: readonly z.core.$ZodIssue[]): string[] =>
    issues.flatMap((issue) => {
      if (issue.code === 'unrecognized_keys') return issue.keys;
      if (issue.code === 'invalid_union') return issue.errors.flatMap(keys);
      return [];
    });
  const result = Run.safeParse(run);
  return result.success ? [] : keys(result.error.issues);
}

function fixture(name: string): unknown {
  const found = runs.find((run) => run.name === name);
  if (found === undefined) throw new Error(`no fixture ${name}`);
  return JSON.parse(JSON.stringify(found.fixture));
}

describe('pine fixtures', () => {
  it('holds a run of every script the dump runs', () => {
    expect(runs.map((run) => run.name).sort()).toEqual(SCRIPTS);
  });

  it.each(runs)('$name parses strictly, its deltas one revision chain', ({ name, fixture }) => {
    const run = Run.parse(fixture);
    expect(run.script).toBe(name);
    const [first, ...rest] = run.deltas;
    expect(first?.base).toBeNull();
    let rev = first?.rev ?? 0;
    for (const delta of rest) {
      if (delta.base !== null) expect(delta.base).toBe(rev);
      rev = delta.rev;
    }
    expect(run.snapshot.barCount).toBe(
      rest.findLast((delta) => delta.base !== null)?.barCount ?? run.snapshot.barCount,
    );
  });

  it('covers every output kind, tails, upserts, removals and unchanged deltas', () => {
    const drawn = new Set<string>();
    const changed = { series: 0, drawings: 0, removed: 0, unchanged: 0 };
    for (const { fixture } of runs) {
      const run = Run.parse(fixture);
      for (const list of Object.keys(LIST_KINDS) as (keyof typeof LIST_KINDS)[]) {
        if (run.snapshot[list].length > 0) drawn.add(LIST_KINDS[list]);
      }
      for (const delta of run.deltas) {
        if (delta.base === null) continue;
        changed.series += delta.series.length;
        changed.drawings += delta.drawings.length;
        changed.removed += delta.removed.length;
        if (delta.rev === delta.base) changed.unchanged += 1;
      }
    }
    expect([...drawn].sort()).toEqual([...OUTPUT_KINDS].sort());
    for (const count of Object.values(changed)) expect(count).toBeGreaterThan(0);
  });

  it('covers logs, alerts, alert call sites and a strategy with trades', () => {
    const logs = Run.parse(fixture('logs-and-alerts'));
    expect(logs.logs.flatMap((batch) => batch.events.map((event) => event.level))).toEqual(
      expect.arrayContaining(['info', 'warning', 'error']),
    );
    expect(logs.alerts.map((alert) => alert.frequency)).toEqual(
      expect.arrayContaining(['all', 'once_per_bar', 'once_per_bar_close']),
    );
    expect(logs.alertCallSites.some((site) => site.isCondition)).toBe(true);
    const strategy = Run.parse(fixture('strategy')).snapshot.strategy;
    expect(strategy?.trades.length).toBeGreaterThan(0);
    expect(strategy?.openTrades.length).toBeGreaterThan(0);
  });

  it('refuses a key the protocol does not name, at any depth', () => {
    const plot = fixture('macd') as { snapshot: { plots: Record<string, unknown>[] } };
    const first = plot.snapshot.plots[0];
    if (first === undefined) throw new Error('macd plots');
    first.offset = 0;
    expect(unrecognized(plot)).toEqual(['offset']);

    const cell = fixture('table') as {
      snapshot: { tables: { cells: Record<string, unknown>[] }[] };
    };
    const firstCell = cell.snapshot.tables[0]?.cells[0];
    if (firstCell === undefined) throw new Error('table cells');
    firstCell.font = 'mono';
    expect(unrecognized(cell)).toEqual(['font']);

    // A series tail sits in a discriminated union inside the union of delta forms.
    const tail = fixture('atr') as { deltas: { series?: Record<string, unknown>[] }[] };
    const firstTail = tail.deltas[1]?.series?.[0];
    if (firstTail === undefined) throw new Error('atr tails');
    firstTail.showLast = 3;
    expect(unrecognized(tail)).toEqual(['showLast']);
  });

  it('keeps the refinements while strict', () => {
    const plot = fixture('macd') as { snapshot: { plots: { colors: unknown[] }[] } };
    plot.snapshot.plots[0]?.colors.pop();
    const result = Run.safeParse(plot);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/one value per bar/);
  });
});

/** One call of an API session: the request as the engine got it, its bar count, and the answer. */
const ApiCall = z.strictObject({
  op: z.string(),
  request: z.record(z.string(), z.unknown()),
  /** How many bars the block beside the request held; `null` when none travelled. */
  bars: z.int().min(0).nullable(),
  status: z.enum(['ok', 'fault']),
  response: z.unknown(),
});
type ApiCall = z.infer<typeof ApiCall>;

const ApiSession = z.strictObject({ calls: z.array(ApiCall).min(1) });

const apiFiles = import.meta.glob('../../test/fixtures/pine/api/*.json', {
  eager: true,
  import: 'default',
});
const sessions = Object.entries(apiFiles).map(([path, fixture]) => ({
  name: path.slice(path.lastIndexOf('/') + 1, -'.json'.length),
  calls: ApiSession.parse(fixture).calls,
}));
const calls = sessions.flatMap((session) => session.calls);

function isOp(op: string): op is EngineOpName {
  return Object.hasOwn(ENGINE_OPS, op);
}

/** The JSON fields of a request, without the `op` that names it. */
function fields(call: ApiCall): Record<string, unknown> {
  const { op, ...rest } = call.request;
  expect(op).toBe(call.op);
  return rest;
}

/** What `call` answered, parsed strictly with the schema its op and status give it. */
function answer(call: ApiCall): unknown {
  if (call.status === 'fault') return strict(EngineFault).parse(call.response);
  if (!isOp(call.op)) throw new Error(`${call.op} answered ok but is no engine op`);
  return strict(ENGINE_OPS[call.op].response).parse(call.response);
}

/** The `kind` of each answer to `op` that was carried out. */
function kinds(op: EngineOpName): string[] {
  return calls
    .filter((call) => call.op === op && call.status === 'ok')
    .map((call) => (answer(call) as { kind: string }).kind);
}

describe('pine engine api fixtures', () => {
  it('holds every session the engine test records', () => {
    expect(sessions.map((session) => session.name).sort()).toEqual([
      'faults',
      'program',
      'session',
    ]);
  });

  it.each(sessions)('$name: every request and answer parses with its op schemas', (session) => {
    for (const call of session.calls) {
      const request = fields(call);
      answer(call);
      if (call.status === 'fault' || !isOp(call.op)) continue;
      const op = ENGINE_OPS[call.op];
      if (op.request === null) expect(request).toEqual({});
      else strict(op.request).parse(request);
      expect(call.bars !== null, `${call.op} bars`).toBe(op.bars);
    }
  });

  it('covers every op, both answers of a run and a create, and every fault kind', () => {
    const carriedOut = new Set(calls.filter((call) => call.status === 'ok').map((call) => call.op));
    expect([...carriedOut].sort()).toEqual(Object.keys(ENGINE_OPS).sort());
    expect(new Set(kinds('instance_run'))).toEqual(new Set(['output', 'needs_data']));
    expect(new Set(kinds('instance_create'))).toEqual(new Set(['created', 'invalid']));
    const faults = calls
      .filter((call) => call.status === 'fault')
      .map((call) => (answer(call) as EngineFault).kind);
    expect(new Set(faults)).toEqual(new Set(ENGINE_FAULT_KINDS));
  });

  it('refuses an answer the protocol does not describe', () => {
    const fault = calls.find((call) => call.status === 'fault');
    expect(
      strict(EngineFault).safeParse({ ...(fault?.response as object), extra: 1 }).success,
    ).toBe(false);
    const needs = calls.find(
      (call) =>
        call.op === 'instance_run' && (call.response as { kind: string }).kind === 'needs_data',
    );
    expect(needs).toBeDefined();
    const empty = { ...(needs?.response as object), requests: [] };
    expect(strict(InstanceRunResponse).safeParse(empty).success).toBe(false);
  });
});
