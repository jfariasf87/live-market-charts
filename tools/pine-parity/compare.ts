// The comparison behind the parity report: what two engines recorded for one script, step by step,
// reduced to findings. Pure (no I/O, no clock): `run.ts` records, this compares, `report.ts` tags
// and writes. Outputs are matched by kind, title and order, never by id, because the two engines
// number their outputs differently (docs/pine-ts.md §5).
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import {
  DRAWING_KINDS,
  type DrawingKind,
  type PineAlertEvent,
  type RunFailureCode,
  SERIES_CHANNELS,
  SERIES_KINDS,
  type SeriesKind,
} from '@md/protocol/pine';

// MARK: What a run records

/** The steps every script goes through on each engine, as `engine.test.ts` drives them. */
export const STEPS = [
  'history',
  'tick 1',
  'tick 2',
  'tick 2 again',
  'tick 3',
  'close',
  'next bar',
] as const;
export type StepName = (typeof STEPS)[number];

/** A JSON value, as a finding carries the two sides' values. */
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

/** What `compile` gave: the diagnostics' codes in order, or why there was no answer. */
export type CompileRecord =
  | {
      readonly kind: 'compiled';
      /** No diagnostic is an error. */
      readonly ok: boolean;
      readonly codes: readonly string[];
    }
  | { readonly kind: 'threw' | 'timeout'; readonly message: string };

/** Where a run that did not finish stopped: before the steps, or at one of them. */
export type StopPoint = 'feed' | 'create' | StepName;

/** How the instance's run went as a whole. */
export type Outcome =
  | { readonly kind: 'ran' }
  /** `createInstance` refused the script (a library, a compile error). */
  | { readonly kind: 'invalid'; readonly code: string }
  | {
      readonly kind: 'threw' | 'timeout';
      readonly at: StopPoint;
      readonly message: string;
    };

/** A script's own runtime error, as the run reported it. */
export interface ScriptError {
  readonly code: string;
  readonly message: string;
}

/** What one `run` answered. */
export type StepResult =
  | {
      readonly kind: 'output';
      readonly error: ScriptError | null;
      readonly rebuilt: boolean;
      /** The delta applied to the output store; `false` when the store asked for a snapshot. */
      readonly inSync: boolean;
    }
  | { readonly kind: 'failed'; readonly code: RunFailureCode; readonly message: string };

/** One step: the run's answer, the whole output after it, and the alerts it fired. */
export interface StepRecord {
  readonly step: StepName;
  readonly result: StepResult;
  /** The output store's snapshot after the step; `null` while nothing was emitted. */
  readonly output: DecodedOutputSnapshot | null;
  readonly alerts: readonly PineAlertEvent[];
}

/** Everything one engine did with one script. */
export interface EngineRecord {
  readonly compile: CompileRecord;
  readonly outcome: Outcome;
  /** The steps that answered, in order: all of them when the outcome is `ran`. */
  readonly steps: readonly StepRecord[];
  readonly compileMs: number;
  /** From the feed's creation to the last step's answer. */
  readonly runMs: number;
}

// MARK: Tolerance

/** The gap two numbers may have: `|a − b| ≤ max(1e-9 × |b|, 1e-8)`, as `expectNear` allows. */
export const TOLERANCE = { relative: 1e-9, absolute: 1e-8 } as const;

/** The largest gap allowed against `b`. */
export function toleranceOf(b: number): number {
  return Math.max(TOLERANCE.relative * Math.abs(b), TOLERANCE.absolute);
}

/** Whether `a` and `b` agree within the tolerance; `na` (NaN) agrees only with `na`. */
export function numbersAgree(a: number, b: number): boolean {
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) && Number.isNaN(b);
  if (a === b) return true;
  return Math.abs(a - b) <= toleranceOf(b);
}

// MARK: Findings

/** A series output as both engines can name it: its kind, title, and place among its namesakes. */
export interface OutputKey {
  readonly kind: SeriesKind;
  readonly title: string | null;
  /** Among the outputs of this kind with this title, in output order, from 0. */
  readonly ordinal: number;
}

/** One bar of a channel: the two values, and their gap when both are numbers. */
export interface Gap {
  readonly bar: number;
  readonly a: Json;
  readonly b: Json;
  /** `|a − b|`; `null` for values that are not two numbers (one side `na`, colours, text). */
  readonly abs: number | null;
  /** `|a − b| / |b|`; `null` where `abs` is, or where `b` is 0. */
  readonly rel: number | null;
}

/** Where a finding was seen: `step` gave its values, `steps` are all the steps it showed at. */
interface Seen {
  readonly step: StepName | null;
  readonly steps: readonly StepName[];
}

/** A finding about compiling: one side compiled and the other did not, or their codes differ. */
export type CompileFinding = Seen & {
  readonly area: 'compile';
  readonly problem: 'outcome' | 'codes';
  readonly a: CompileRecord;
  readonly b: CompileRecord;
};

/** The runs ended differently (ran, invalid, threw, timed out). */
export type OutcomeFinding = Seen & {
  readonly area: 'outcome';
  readonly a: Outcome;
  readonly b: Outcome;
};

/** A step's answer differs: output or failure, a script error, `rebuilt`, or the store's sync. */
export type RunFinding = Seen & {
  readonly area: 'run';
  readonly problem: 'result' | 'error' | 'rebuilt' | 'sync';
  readonly a: Json;
  readonly b: Json;
};

/** A series output only one engine has, or a matched pair that differs. */
export type SeriesFinding = Seen & { readonly area: 'series'; readonly output: OutputKey } & (
    | { readonly problem: 'missing'; readonly missingOn: 'a' | 'b' }
    | { readonly problem: 'bars'; readonly a: number; readonly b: number }
    | {
        readonly problem: 'channel';
        readonly channel: string;
        /** Values within the tolerance, or exactly (colours, flags, text). */
        readonly compared: 'tolerance' | 'exact';
        /** Bars outside the tolerance, or not equal. */
        readonly outside: number;
        /** The bar furthest outside the tolerance, or the first that differs. */
        readonly worst: Gap;
      }
    | { readonly problem: 'field'; readonly field: string; readonly a: Json; readonly b: Json }
  );

/** A drawing kind whose counts differ, or matched pairs whose first differing field is `field`. */
export type DrawingFinding = Seen & { readonly area: 'drawing'; readonly kind: DrawingKind } & (
    | { readonly problem: 'count'; readonly a: number; readonly b: number }
    | {
        readonly problem: 'field';
        readonly field: string;
        /** How many pairs differ first in this field. */
        readonly pairs: number;
        /** The first such pair, its values, and whether its object is time-anchored. */
        readonly index: number;
        readonly a: Json;
        readonly b: Json;
        readonly timeAnchored: boolean;
      }
  );

/** The fields alert events are matched on, in the order they are compared. */
export const ALERT_FIELDS = ['bar', 'message', 'frequency', 'isConfirmed'] as const;
export type AlertField = (typeof ALERT_FIELDS)[number];

/** A step fired a different number of alerts, or matched events differ first in `field`. */
export type AlertFinding = Seen & { readonly area: 'alert' } & (
    | { readonly problem: 'count'; readonly a: number; readonly b: number }
    | {
        readonly problem: 'field';
        readonly field: AlertField;
        readonly pairs: number;
        readonly index: number;
        readonly a: Json;
        readonly b: Json;
      }
  );

/**
 * The trade fields compared, all within the tolerance: for the bars, whole numbers, that is
 * exactly. Quantity, commission, run-up and drawdown are left out, as §5 knows they differ.
 */
export const TRADE_FIELDS = ['entryBar', 'exitBar', 'entryPrice', 'exitPrice', 'profit'] as const;
export const OPEN_TRADE_FIELDS = ['entryBar', 'entryPrice'] as const;

/** One side has a strategy report and the other not, or the trades differ. */
export type StrategyFinding = Seen & { readonly area: 'strategy' } & (
    | { readonly problem: 'report'; readonly a: boolean; readonly b: boolean }
    | {
        readonly problem: 'count';
        readonly list: 'trades' | 'openTrades';
        readonly a: number;
        readonly b: number;
      }
    | {
        readonly problem: 'field';
        readonly list: 'trades' | 'openTrades';
        readonly field: string;
        readonly pairs: number;
        readonly index: number;
        readonly a: number;
        readonly b: number;
      }
  );

export type Finding =
  | CompileFinding
  | OutcomeFinding
  | RunFinding
  | SeriesFinding
  | DrawingFinding
  | AlertFinding
  | StrategyFinding;

/** The comparison of one script. */
export interface Comparison {
  readonly findings: readonly Finding[];
  readonly series: {
    /** Series outputs on either side, matched by kind, title and order, at any step compared. */
    readonly outputs: number;
    /** Of those, the ones without a finding. */
    readonly same: number;
    /** The largest `|a − b| / |b|` of any value bar compared, within the tolerance or not. */
    readonly worstRel: number | null;
  };
}

// MARK: Comparing values

/** A value as a finding carries it: NaN becomes `null`, as JSON has it. */
function json(value: unknown): Json {
  if (typeof value === 'number') return Number.isNaN(value) ? null : value;
  if (value === undefined) return null;
  if (Array.isArray(value)) return value.map(json);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, json(item)]));
  }
  return value as Json;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The first place `a` and `b` differ, depth first; numbers in `tolerant` fields within the tolerance. */
function firstDifference(
  a: unknown,
  b: unknown,
  path: string,
  leaf: string,
  tolerant: ReadonlySet<string>,
): { readonly path: string; readonly a: Json; readonly b: Json } | null {
  if (typeof a === 'number' && typeof b === 'number') {
    const same = tolerant.has(leaf) ? numbersAgree(a, b) : Object.is(a, b) || a === b;
    return same ? null : { path, a: json(a), b: json(b) };
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const shared = Math.min(a.length, b.length);
    for (let index = 0; index < shared; index += 1) {
      const found = firstDifference(a[index], b[index], `${path}[${index}]`, leaf, tolerant);
      if (found !== null) return found;
    }
    return a.length === b.length ? null : { path: `${path}.length`, a: a.length, b: b.length };
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = [...Object.keys(a), ...Object.keys(b).filter((key) => !(key in a))];
    for (const key of keys) {
      const at = path === '' ? key : `${path}.${key}`;
      const found = firstDifference(a[key], b[key], at, key, tolerant);
      if (found !== null) return found;
    }
    return null;
  }
  return a === b ? null : { path, a: json(a), b: json(b) };
}

// MARK: Series

const SERIES_LISTS = {
  plot: 'plots',
  marker: 'markers',
  arrow: 'arrows',
  background: 'backgrounds',
  bar_color: 'barColors',
  fill: 'fills',
  candle: 'candles',
} as const satisfies Readonly<Record<SeriesKind, keyof DecodedOutputSnapshot>>;

/** A series output read generically: its id, title, channels and fields by name. */
type AnySeries = Readonly<Record<string, unknown>> & {
  readonly id: number;
  readonly title: string | null;
};

/** Colour channels and fields (`colors`, `textColor`, `cells[2].bgColor`) hold packed colours. */
export function isColorName(name: string): boolean {
  return /colors?$/i.test(name);
}

/** The series fields compared within the tolerance; the others, and every colour, exactly. */
const TOLERANT_SERIES_FIELDS: ReadonlySet<string> = new Set(['histBase']);

function keyString(key: OutputKey): string {
  return JSON.stringify([key.kind, key.title, key.ordinal]);
}

/** Every series output of `snapshot` with its key, in kind order then output order. */
function keyedSeries(
  snapshot: DecodedOutputSnapshot,
): { readonly key: OutputKey; readonly item: AnySeries }[] {
  const keyed: { key: OutputKey; item: AnySeries }[] = [];
  for (const kind of SERIES_KINDS) {
    const seen = new Map<string | null, number>();
    for (const item of snapshot[SERIES_LISTS[kind]] as readonly AnySeries[]) {
      const ordinal = seen.get(item.title) ?? 0;
      seen.set(item.title, ordinal + 1);
      keyed.push({ key: { kind, title: item.title, ordinal }, item });
    }
  }
  return keyed;
}

/** What a fill's `plotA`/`plotB` id stands for on its own engine: the plot's key. */
function plotKeys(snapshot: DecodedOutputSnapshot): ReadonlyMap<number, string> {
  const keys = new Map<number, string>();
  for (const { key, item } of keyedSeries(snapshot)) {
    if (key.kind === 'plot') keys.set(item.id, keyString(key));
  }
  return keys;
}

/** The fields of a series output other than its id and channels; plot references by key. */
function seriesFields(
  kind: SeriesKind,
  item: AnySeries,
  plots: ReadonlyMap<number, string>,
): Record<string, unknown> {
  const channels: ReadonlySet<string> = new Set(Object.keys(SERIES_CHANNELS[kind]));
  const fields: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(item)) {
    if (name === 'id' || channels.has(name)) continue;
    fields[name] =
      kind === 'fill' && (name === 'plotA' || name === 'plotB')
        ? (plots.get(value as number) ?? null)
        : value;
  }
  return fields;
}

interface ChannelStats {
  readonly compared: 'tolerance' | 'exact';
  readonly outside: number;
  readonly worst: Gap | null;
  readonly worstRel: number | null;
}

/** How far a bar is outside the tolerance, to pick the worst: `na` against a number is furthest. */
function excess(a: number, b: number): number {
  if (Number.isNaN(a) !== Number.isNaN(b)) return Number.POSITIVE_INFINITY;
  return Math.abs(a - b) / toleranceOf(b);
}

function numberChannel(a: ArrayLike<number>, b: ArrayLike<number>, bars: number): ChannelStats {
  let outside = 0;
  let worst: Gap | null = null;
  let worstExcess = 0;
  let worstRel: number | null = null;
  for (let bar = 0; bar < bars; bar += 1) {
    const x = a[bar] as number;
    const y = b[bar] as number;
    if (!Number.isNaN(x) && !Number.isNaN(y) && y !== 0) {
      const rel = Math.abs(x - y) / Math.abs(y);
      if (worstRel === null || rel > worstRel) worstRel = rel;
    }
    if (numbersAgree(x, y)) continue;
    outside += 1;
    const over = excess(x, y);
    if (worst === null || over > worstExcess) {
      worstExcess = over;
      const both = !Number.isNaN(x) && !Number.isNaN(y);
      worst = {
        bar,
        a: json(x),
        b: json(y),
        abs: both ? Math.abs(x - y) : null,
        rel: both && y !== 0 ? Math.abs(x - y) / Math.abs(y) : null,
      };
    }
  }
  return { compared: 'tolerance', outside, worst, worstRel };
}

function exactChannel(a: ArrayLike<unknown>, b: ArrayLike<unknown>, bars: number): ChannelStats {
  let outside = 0;
  let worst: Gap | null = null;
  for (let bar = 0; bar < bars; bar += 1) {
    const x = a[bar];
    const y = b[bar];
    if (Object.is(x, y)) continue;
    outside += 1;
    worst ??= { bar, a: json(x), b: json(y), abs: null, rel: null };
  }
  return { compared: 'exact', outside, worst, worstRel: null };
}

/** A finding of one step, before the steps that show it again are folded into it. */
type StepFinding = (
  | RunFinding
  | SeriesFinding
  | DrawingFinding
  | AlertFinding
  | StrategyFinding
) & {
  readonly step: StepName;
};

const seenAt = (step: StepName): Seen & { step: StepName } => ({ step, steps: [step] });

interface SeriesStep {
  readonly keys: readonly string[];
  readonly findings: readonly StepFinding[];
  readonly worstRel: number | null;
}

function maxRel(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/** The series outputs of one step, matched by kind, title and order. */
export function compareSeries(
  a: DecodedOutputSnapshot,
  b: DecodedOutputSnapshot,
  step: StepName,
): SeriesStep {
  const left = keyedSeries(a);
  const right = new Map(keyedSeries(b).map((entry) => [keyString(entry.key), entry]));
  const plotsA = plotKeys(a);
  const plotsB = plotKeys(b);
  const keys: string[] = [];
  const findings: StepFinding[] = [];
  let worstRel: number | null = null;

  for (const { key, item } of left) {
    const id = keyString(key);
    keys.push(id);
    const other = right.get(id);
    right.delete(id);
    if (other === undefined) {
      findings.push({
        area: 'series',
        output: key,
        problem: 'missing',
        missingOn: 'b',
        ...seenAt(step),
      });
      continue;
    }
    const channels = SERIES_CHANNELS[key.kind] as Readonly<Record<string, string>>;
    const names = Object.keys(channels);
    const first = names[0] ?? '';
    const barsA = (item[first] as ArrayLike<unknown>).length;
    const barsB = (other.item[first] as ArrayLike<unknown>).length;
    if (barsA !== barsB) {
      findings.push({
        area: 'series',
        output: key,
        problem: 'bars',
        a: barsA,
        b: barsB,
        ...seenAt(step),
      });
    }
    const bars = Math.min(barsA, barsB);
    for (const channel of names) {
      const x = item[channel] as ArrayLike<number>;
      const y = other.item[channel] as ArrayLike<number>;
      const stats =
        channels[channel] === 'number' && !isColorName(channel)
          ? numberChannel(x, y, bars)
          : exactChannel(x, y, bars);
      worstRel = maxRel(worstRel, stats.worstRel);
      if (stats.worst !== null) {
        findings.push({
          area: 'series',
          output: key,
          problem: 'channel',
          channel,
          compared: stats.compared,
          outside: stats.outside,
          worst: stats.worst,
          ...seenAt(step),
        });
      }
    }
    const field = firstDifference(
      seriesFields(key.kind, item, plotsA),
      seriesFields(key.kind, other.item, plotsB),
      '',
      '',
      TOLERANT_SERIES_FIELDS,
    );
    if (field !== null) {
      findings.push({
        area: 'series',
        output: key,
        problem: 'field',
        field: field.path,
        a: field.a,
        b: field.b,
        ...seenAt(step),
      });
    }
  }
  for (const [id, { key }] of right) {
    keys.push(id);
    findings.push({
      area: 'series',
      output: key,
      problem: 'missing',
      missingOn: 'a',
      ...seenAt(step),
    });
  }
  return { keys, findings, worstRel };
}

// MARK: Drawings

const DRAWING_LISTS = {
  hline: 'hlines',
  line: 'lines',
  label: 'labels',
  box: 'boxes',
  table: 'tables',
  linefill: 'linefills',
  polyline: 'polylines',
} as const satisfies Readonly<Record<DrawingKind, keyof DecodedOutputSnapshot>>;

/** The position fields of each kind, compared within the tolerance; the rest exactly. */
export const POSITION_FIELDS: Readonly<Record<DrawingKind, readonly string[]>> = {
  hline: ['value'],
  line: ['x1', 'y1', 'x2', 'y2'],
  label: ['x', 'y'],
  box: ['left', 'top', 'right', 'bottom'],
  table: [],
  linefill: [],
  polyline: ['index', 'price'],
};

/** A drawing without its id; a linefill's lines by their place in the lines list. */
function comparable(
  kind: DrawingKind,
  item: Readonly<Record<string, unknown>>,
  lines: readonly number[],
): Record<string, unknown> {
  const { id: _id, ...rest } = item;
  if (kind !== 'linefill') return rest;
  const place = (lineId: unknown): number | null => {
    const at = lines.indexOf(lineId as number);
    return at < 0 ? null : at;
  };
  return { ...rest, line1: place(rest.line1), line2: place(rest.line2) };
}

/** Pairs that differ, grouped by their first differing field, in the order first seen. */
function groupPairs<F>(
  differences: readonly {
    readonly index: number;
    readonly field: string;
    readonly a: Json;
    readonly b: Json;
    readonly extra: F;
  }[],
): { field: string; pairs: number; index: number; a: Json; b: Json; extra: F }[] {
  const groups = new Map<
    string,
    { field: string; pairs: number; index: number; a: Json; b: Json; extra: F }
  >();
  for (const difference of differences) {
    const group = groups.get(difference.field);
    if (group === undefined) groups.set(difference.field, { ...difference, pairs: 1 });
    else group.pairs += 1;
  }
  return [...groups.values()];
}

/** The drawings of one step, per kind: the counts, then the objects matched in order. */
export function compareDrawings(
  a: DecodedOutputSnapshot,
  b: DecodedOutputSnapshot,
  step: StepName,
): StepFinding[] {
  const findings: StepFinding[] = [];
  const linesA = a.lines.map((line) => line.id);
  const linesB = b.lines.map((line) => line.id);
  for (const kind of DRAWING_KINDS) {
    const left = a[DRAWING_LISTS[kind]] as readonly Readonly<Record<string, unknown>>[];
    const right = b[DRAWING_LISTS[kind]] as readonly Readonly<Record<string, unknown>>[];
    if (left.length !== right.length) {
      findings.push({
        area: 'drawing',
        kind,
        problem: 'count',
        a: left.length,
        b: right.length,
        ...seenAt(step),
      });
    }
    const tolerant: ReadonlySet<string> = new Set(POSITION_FIELDS[kind]);
    const differences: { index: number; field: string; a: Json; b: Json; extra: boolean }[] = [];
    for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
      const x = left[index] ?? {};
      const y = right[index] ?? {};
      const found = firstDifference(
        comparable(kind, x, linesA),
        comparable(kind, y, linesB),
        '',
        '',
        tolerant,
      );
      if (found !== null) {
        const anchored = x.timeAnchored === true || y.timeAnchored === true;
        differences.push({ index, field: found.path, a: found.a, b: found.b, extra: anchored });
      }
    }
    for (const group of groupPairs(differences)) {
      findings.push({
        area: 'drawing',
        kind,
        problem: 'field',
        field: group.field,
        pairs: group.pairs,
        index: group.index,
        a: group.a,
        b: group.b,
        timeAnchored: group.extra,
        ...seenAt(step),
      });
    }
  }
  return findings;
}

// MARK: Alerts

/** One step's alert events, matched in order on bar, message, frequency and `isConfirmed`. */
export function compareAlerts(
  a: readonly PineAlertEvent[],
  b: readonly PineAlertEvent[],
  step: StepName,
): StepFinding[] {
  const findings: StepFinding[] = [];
  if (a.length !== b.length) {
    findings.push({ area: 'alert', problem: 'count', a: a.length, b: b.length, ...seenAt(step) });
  }
  const differences: { index: number; field: AlertField; a: Json; b: Json; extra: null }[] = [];
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const x = a[index];
    const y = b[index];
    if (x === undefined || y === undefined) continue;
    const field = ALERT_FIELDS.find((name) => x[name] !== y[name]);
    if (field !== undefined)
      differences.push({ index, field, a: x[field], b: y[field], extra: null });
  }
  for (const group of groupPairs(differences)) {
    findings.push({
      area: 'alert',
      problem: 'field',
      field: group.field as AlertField,
      pairs: group.pairs,
      index: group.index,
      a: group.a,
      b: group.b,
      ...seenAt(step),
    });
  }
  return findings;
}

// MARK: Strategy

type TradeLike = Readonly<Record<string, unknown>>;

function compareTrades(
  list: 'trades' | 'openTrades',
  fields: readonly string[],
  a: readonly TradeLike[],
  b: readonly TradeLike[],
  step: StepName,
): StepFinding[] {
  const findings: StepFinding[] = [];
  if (a.length !== b.length) {
    findings.push({
      area: 'strategy',
      problem: 'count',
      list,
      a: a.length,
      b: b.length,
      ...seenAt(step),
    });
  }
  const differences: { index: number; field: string; a: Json; b: Json; extra: null }[] = [];
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const x = a[index] ?? {};
    const y = b[index] ?? {};
    const field = fields.find((name) => !numbersAgree(x[name] as number, y[name] as number));
    if (field !== undefined) {
      differences.push({ index, field, a: json(x[field]), b: json(y[field]), extra: null });
    }
  }
  for (const group of groupPairs(differences)) {
    findings.push({
      area: 'strategy',
      problem: 'field',
      list,
      field: group.field,
      pairs: group.pairs,
      index: group.index,
      a: group.a as number,
      b: group.b as number,
      ...seenAt(step),
    });
  }
  return findings;
}

/** One step's strategy reports: trade counts, then each trade; equity is never compared (§5). */
export function compareStrategy(
  a: DecodedOutputSnapshot,
  b: DecodedOutputSnapshot,
  step: StepName,
): StepFinding[] {
  if (a.strategy === null || b.strategy === null) {
    if (a.strategy === b.strategy) return [];
    return [
      {
        area: 'strategy',
        problem: 'report',
        a: a.strategy !== null,
        b: b.strategy !== null,
        ...seenAt(step),
      },
    ];
  }
  return [
    ...compareTrades('trades', TRADE_FIELDS, a.strategy.trades, b.strategy.trades, step),
    ...compareTrades(
      'openTrades',
      OPEN_TRADE_FIELDS,
      a.strategy.openTrades,
      b.strategy.openTrades,
      step,
    ),
  ];
}

// MARK: Steps and runs

function resultOf(result: StepResult): Json {
  return result.kind === 'output' ? 'output' : `failed: ${result.code}`;
}

/** The run-level differences of one step: its answer, a script error, `rebuilt`, the store. */
function compareResults(a: StepResult, b: StepResult, step: StepName): StepFinding[] {
  if (a.kind !== 'output' || b.kind !== 'output') {
    const same = a.kind === 'failed' && b.kind === 'failed' && a.code === b.code;
    return same
      ? []
      : [{ area: 'run', problem: 'result', a: resultOf(a), b: resultOf(b), ...seenAt(step) }];
  }
  const findings: StepFinding[] = [];
  // Error codes are each engine's own (§5): only whether the script stopped is compared.
  if ((a.error === null) !== (b.error === null)) {
    findings.push({
      area: 'run',
      problem: 'error',
      a: a.error?.code ?? null,
      b: b.error?.code ?? null,
      ...seenAt(step),
    });
  }
  if (a.rebuilt !== b.rebuilt) {
    findings.push({ area: 'run', problem: 'rebuilt', a: a.rebuilt, b: b.rebuilt, ...seenAt(step) });
  }
  if (a.inSync !== b.inSync) {
    findings.push({ area: 'run', problem: 'sync', a: a.inSync, b: b.inSync, ...seenAt(step) });
  }
  return findings;
}

/** What makes two step findings the same finding seen again at another step. */
function foldKey(finding: StepFinding): string {
  switch (finding.area) {
    case 'run':
      return `run|${finding.problem}`;
    case 'series': {
      const what =
        finding.problem === 'channel'
          ? finding.channel
          : finding.problem === 'field'
            ? finding.field
            : '';
      return `series|${keyString(finding.output)}|${finding.problem}|${what}`;
    }
    case 'drawing':
      return `drawing|${finding.kind}|${finding.problem}|${finding.problem === 'field' ? finding.field : ''}`;
    case 'alert':
      return `alert|${finding.problem}|${finding.problem === 'field' ? finding.field : ''}`;
    case 'strategy':
      return `strategy|${finding.problem}|${finding.problem === 'report' ? '' : finding.list}|${finding.problem === 'field' ? finding.field : ''}`;
  }
}

/** How bad a step's finding is, to keep the worst step's values when it folds. */
function magnitude(finding: StepFinding): number {
  if (finding.area === 'series' && finding.problem === 'channel') {
    const { worst } = finding;
    if (finding.compared === 'exact') return finding.outside;
    if (worst.abs === null) return Number.POSITIVE_INFINITY;
    return worst.abs / toleranceOf(worst.b as number);
  }
  if ('pairs' in finding) return finding.pairs;
  if (
    finding.area !== 'run' &&
    'a' in finding &&
    typeof finding.a === 'number' &&
    typeof finding.b === 'number'
  ) {
    return Math.abs(finding.a - finding.b);
  }
  return 0;
}

/** Findings seen at several steps become one, with the worst step's values and every step. */
function fold(findings: readonly StepFinding[]): Finding[] {
  const folded = new Map<string, { worst: StepFinding; steps: StepName[] }>();
  for (const finding of findings) {
    const key = foldKey(finding);
    const entry = folded.get(key);
    if (entry === undefined) {
      folded.set(key, { worst: finding, steps: [finding.step] });
      continue;
    }
    if (!entry.steps.includes(finding.step)) entry.steps.push(finding.step);
    if (magnitude(finding) > magnitude(entry.worst)) entry.worst = finding;
  }
  return [...folded.values()].map(({ worst, steps }) => ({ ...worst, steps }));
}

/** Whether two compile records agree: both compiled with the same outcome, or neither did. */
function compileFindings(a: CompileRecord, b: CompileRecord): Finding[] {
  const none = { step: null, steps: [] };
  const okA = a.kind === 'compiled' && a.ok;
  const okB = b.kind === 'compiled' && b.ok;
  if (okA !== okB || (a.kind === 'compiled') !== (b.kind === 'compiled')) {
    return [{ area: 'compile', problem: 'outcome', a, b, ...none }];
  }
  if (a.kind === 'compiled' && b.kind === 'compiled') {
    const sorted = (codes: readonly string[]) => [...codes].sort().join(' ');
    if (sorted(a.codes) !== sorted(b.codes))
      return [{ area: 'compile', problem: 'codes', a, b, ...none }];
  }
  return [];
}

function stopOf(outcome: Outcome): StopPoint | null {
  return outcome.kind === 'threw' || outcome.kind === 'timeout' ? outcome.at : null;
}

/** Compares what two engines recorded for one script. */
export function compareRecords(a: EngineRecord, b: EngineRecord): Comparison {
  const findings: Finding[] = compileFindings(a.compile, b.compile);
  if (a.outcome.kind !== b.outcome.kind || stopOf(a.outcome) !== stopOf(b.outcome)) {
    findings.push({ area: 'outcome', a: a.outcome, b: b.outcome, step: null, steps: [] });
  }
  const perStep: StepFinding[] = [];
  const keys = new Set<string>();
  const withFindings = new Set<string>();
  let worstRel: number | null = null;
  const steps = Math.min(a.steps.length, b.steps.length);
  for (let index = 0; index < steps; index += 1) {
    const x = a.steps[index];
    const y = b.steps[index];
    if (x === undefined || y === undefined) continue;
    perStep.push(...compareResults(x.result, y.result, x.step));
    if (x.result.kind !== 'output' || y.result.kind !== 'output') continue;
    if (x.output !== null && y.output !== null) {
      const series = compareSeries(x.output, y.output, x.step);
      for (const key of series.keys) keys.add(key);
      for (const finding of series.findings) {
        if (finding.area === 'series') withFindings.add(keyString(finding.output));
      }
      worstRel = maxRel(worstRel, series.worstRel);
      perStep.push(
        ...series.findings,
        ...compareDrawings(x.output, y.output, x.step),
        ...compareStrategy(x.output, y.output, x.step),
      );
    } else if ((x.output === null) !== (y.output === null)) {
      perStep.push({
        area: 'run',
        problem: 'result',
        a: x.output === null ? 'no output' : 'output',
        b: y.output === null ? 'no output' : 'output',
        ...seenAt(x.step),
      });
    }
    perStep.push(...compareAlerts(x.alerts, y.alerts, x.step));
  }
  findings.push(...fold(perStep));
  return {
    findings,
    series: { outputs: keys.size, same: keys.size - withFindings.size, worstRel },
  };
}
