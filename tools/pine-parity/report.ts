// The parity report: `parity.json` (its shape is `ParityReport`) and `parity.md`, which the user
// reads about the engine switch. Each finding that matches a row of docs/pine-ts.md §5, a
// difference already known, is tagged with that row's name; `KNOWN_DIFFERENCES` is that table, and
// it is extended as the report shows more.
import { fixed, plural } from '@md/core/format';
import {
  type Comparison,
  type CompileRecord,
  compareRecords,
  type EngineRecord,
  type Finding,
  isColorName,
  type Json,
  type Outcome,
  type OutputKey,
  type SeriesFinding,
  STEPS,
  type StepName,
  type StrategyFinding,
  TOLERANCE,
} from './compare.ts';

// MARK: The report's shape

/** A finding, with the §5 rows it matches. */
export type TaggedFinding = Finding & { readonly tags: readonly string[] };

/** One engine's side of a script: how it compiled and ran, and how long that took. */
export interface ScriptSide {
  readonly compile: CompileRecord;
  readonly outcome: Outcome;
  /** The first step that failed, with its code, or the first script error; `null` for neither. */
  readonly trouble: string | null;
  readonly compileMs: number;
  readonly runMs: number;
  /** Drawing objects at the last step it ran. */
  readonly drawings: number;
  /** Alert events over every step. */
  readonly alerts: number;
  /** Closed trades at the last step; `null` when the script never had a strategy report. */
  readonly trades: number | null;
}

/** One script: both sides, the series summary, and every finding. */
export interface ScriptReport {
  /** The file name without `.pine`. */
  readonly name: string;
  /** The folder the file is in. */
  readonly group: string;
  readonly a: ScriptSide;
  readonly b: ScriptSide;
  readonly series: Comparison['series'];
  readonly findings: readonly TaggedFinding[];
}

/** `parity.json`. */
export interface ParityReport {
  readonly engines: { readonly a: string; readonly b: string };
  /** Closed bars before the steps. */
  readonly bars: number;
  /** The walk's seed; `null` for DegenView's corpus walk. */
  readonly seed: number | null;
  readonly steps: readonly StepName[];
  readonly tolerance: typeof TOLERANCE;
  readonly totals: {
    readonly scripts: number;
    readonly same: number;
    readonly differing: number;
    /** Scripts with at least one finding no §5 row explains. */
    readonly unexplained: number;
  };
  /** In the order the scripts were given. */
  readonly scripts: readonly ScriptReport[];
}

// MARK: §5 tags

/** What a tag rule may look at besides the finding. */
export interface TagContext {
  readonly source: string;
  readonly a: EngineRecord;
  readonly b: EngineRecord;
}

/** A row of docs/pine-ts.md §5 and the findings it explains. */
export interface KnownDifference {
  /** The row's name, as §5's first column has it. */
  readonly name: string;
  readonly matches: (finding: Finding, context: TagContext) => boolean;
}

/** DegenView's named colours against TradingView's, as §5 lists them (RGB, no alpha). */
const NAMED_COLOR_PAIRS: readonly (readonly [number, number])[] = [
  [0x000000, 0x363a45],
  [0x2196f3, 0x2962ff],
  [0x0d47a1, 0x311b92],
  [0x827717, 0x808000],
  [0x00897b, 0x089981],
  [0xffeb3b, 0xfdd835],
];

/** The two colours of a colour finding, or `null` for any other finding. */
function colorsOf(finding: Finding): readonly [number, number] | null {
  let name: string | null = null;
  let a: Json = null;
  let b: Json = null;
  if (finding.area === 'series' && finding.problem === 'channel') {
    name = finding.channel;
    a = finding.worst.a;
    b = finding.worst.b;
  } else if (
    (finding.area === 'series' || finding.area === 'drawing') &&
    finding.problem === 'field'
  ) {
    name = finding.field;
    a = finding.a;
    b = finding.b;
  }
  if (name === null || !isColorName(name) || typeof a !== 'number' || typeof b !== 'number') {
    return null;
  }
  return [a, b];
}

const rgb = (color: number): number => Math.floor(color / 0x100);
const alpha = (color: number): number => color % 0x100;

/** The values of a numeric finding, for the precision rule. */
function numbersOf(finding: Finding): readonly [number, number] | null {
  if (finding.area === 'series' && finding.problem === 'channel') {
    const { a, b } = finding.worst;
    return finding.compared === 'tolerance' && typeof a === 'number' && typeof b === 'number'
      ? [a, b]
      : null;
  }
  if (
    (finding.area === 'drawing' && finding.problem === 'field') ||
    (finding.area === 'strategy' && finding.problem === 'field')
  ) {
    const { a, b } = finding;
    return typeof a === 'number' && typeof b === 'number' && !isColorName(finding.field)
      ? [a, b]
      : null;
  }
  return null;
}

/** Ten-decimal roundings that add up along a calculation stay this close (§5, precision). */
const PRECISION_GAP = 1e-6;

/** A finding about what a script drew or fired, rather than how it compiled or ran. */
function isOutput(finding: Finding): boolean {
  return (
    finding.area === 'series' ||
    finding.area === 'drawing' ||
    finding.area === 'alert' ||
    finding.area === 'strategy'
  );
}

/** Seen only at the live steps, never at the history. */
const liveOnly = (finding: Finding): boolean =>
  finding.steps.length > 0 && !finding.steps.includes('history');

const codesOf = (record: CompileRecord): readonly string[] =>
  record.kind === 'compiled' ? record.codes : [];

const ranWithError = (record: EngineRecord): boolean =>
  record.steps.some((step) => step.result.kind === 'output' && step.result.error !== null);

const compiledOk = (record: CompileRecord): boolean => record.kind === 'compiled' && record.ok;

export const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    name: 'Named colours',
    matches: (finding) => {
      const colors = colorsOf(finding);
      if (colors === null) return false;
      const [a, b] = colors.map(rgb);
      return NAMED_COLOR_PAIRS.some(([x, y]) => (a === x && b === y) || (a === y && b === x));
    },
  },
  {
    name: 'Default plot colour',
    matches: (finding) => {
      const colors = finding.area === 'series' ? colorsOf(finding) : null;
      if (colors === null || finding.area !== 'series' || finding.output.kind !== 'plot') {
        return false;
      }
      const pair = colors.map(rgb).sort((x, y) => x - y);
      return pair[0] === 0x2196f3 && pair[1] === 0x2962ff;
    },
  },
  {
    name: 'color.new alpha',
    matches: (finding) => {
      const colors = colorsOf(finding);
      if (colors === null) return false;
      const [a, b] = colors;
      return rgb(a) === rgb(b) && Math.abs(alpha(a) - alpha(b)) <= 2;
    },
  },
  {
    name: 'Number precision',
    matches: (finding) => {
      const values = numbersOf(finding);
      if (values === null) return false;
      const [a, b] = values;
      return Math.abs(a - b) <= PRECISION_GAP * Math.max(1, Math.abs(b));
    },
  },
  {
    name: 'Pine versions',
    matches: (finding, { a, b }) =>
      (finding.area === 'compile' || finding.area === 'outcome') &&
      (codesOf(a.compile).includes('PINE0002') || codesOf(b.compile).includes('PINE0002')),
  },
  {
    name: 'Compile errors',
    matches: (finding, { a, b }) =>
      finding.area === 'compile' &&
      finding.a.kind === 'compiled' &&
      finding.b.kind === 'compiled' &&
      !codesOf(a.compile).includes('PINE0002') &&
      !codesOf(b.compile).includes('PINE0002'),
  },
  {
    name: 'Unknown builtins',
    matches: (finding, { a, b }) =>
      finding.area === 'compile' &&
      finding.problem === 'outcome' &&
      ((compiledOk(a.compile) && ranWithError(a)) || (compiledOk(b.compile) && ranWithError(b))),
  },
  {
    name: 'Options per bar',
    matches: (finding) =>
      finding.area === 'series' &&
      finding.problem === 'field' &&
      (finding.field === 'display' || finding.field === 'histBase'),
  },
  {
    name: 'plot(show_last)',
    matches: (finding, { source }) =>
      finding.area === 'series' &&
      finding.problem === 'channel' &&
      finding.output.kind === 'plot' &&
      /\bshow_last\b/.test(source),
  },
  {
    name: 'plotchar(text) per bar',
    matches: (finding, { source }) =>
      finding.area === 'series' &&
      finding.problem === 'channel' &&
      finding.channel === 'texts' &&
      /\bplotchar\s*\(/.test(source),
  },
  {
    name: 'Box text size',
    matches: (finding) =>
      finding.area === 'drawing' &&
      finding.kind === 'box' &&
      finding.problem === 'field' &&
      finding.field === 'textSize' &&
      [finding.a, finding.b].includes('normal') &&
      [finding.a, finding.b].includes('auto'),
  },
  {
    name: 'Strategy quantities',
    matches: (finding, { source }) =>
      finding.area === 'strategy' &&
      finding.problem === 'field' &&
      /\bpercent_of_equity\b/.test(source),
  },
  {
    name: 'request.security symbols',
    matches: (finding, { source }) =>
      isOutput(finding) && !liveOnly(finding) && /\brequest\.security\s*\(/.test(source),
  },
  {
    name: 'ticker.renko() and the other constructions in request.security',
    matches: (finding, { source }) =>
      isOutput(finding) &&
      /\bticker\.(renko|heikinashi|kagi|linebreak|pointfigure)\s*\(/.test(source),
  },
  {
    name: 'Higher-timeframe values on the realtime bar',
    matches: (finding, { source }) =>
      isOutput(finding) && liveOnly(finding) && /\brequest\.security\s*\(/.test(source),
  },
  {
    name: 'timeframe.in_seconds() of a month',
    matches: (finding, { source }) =>
      isOutput(finding) && /\btimeframe\.in_seconds\s*\(/.test(source),
  },
  {
    name: 'alertcondition on ticks',
    matches: (finding, { source }) =>
      finding.area === 'alert' && liveOnly(finding) && /\balertcondition\s*\(/.test(source),
  },
  {
    name: 'varip',
    matches: (finding, { source }) =>
      isOutput(finding) && liveOnly(finding) && /\bvarip\b/.test(source),
  },
  {
    name: 'Time-anchored drawings',
    matches: (finding) =>
      finding.area === 'drawing' && finding.problem === 'field' && finding.timeAnchored,
  },
  {
    name: 'Same-symbol higher timeframes',
    matches: (finding, { source }) =>
      isOutput(finding) && /\brequest\.security\s*\(\s*syminfo\.tickerid\b/.test(source),
  },
  {
    name: 'A library as an instance',
    matches: (finding, { source }) =>
      finding.area === 'outcome' &&
      [finding.a, finding.b].some((side) => side.kind === 'invalid' && side.code === 'PINE3001') &&
      /^\s*library\s*\(/m.test(source),
  },
  {
    name: 'format.mintick',
    matches: (finding, { source }) =>
      finding.area === 'drawing' &&
      finding.problem === 'field' &&
      finding.field === 'text' &&
      /\bformat\.mintick\b/.test(source),
  },
  {
    name: 'Gradient colours',
    matches: (finding, { source }) => {
      const colors = colorsOf(finding);
      if (colors === null || !/\bcolor\.from_gradient\s*\(/.test(source)) return false;
      const [a, b] = colors;
      const channel = (color: number, shift: number) => Math.floor(color / 2 ** shift) % 0x100;
      return [8, 16, 24].every((shift) => Math.abs(channel(a, shift) - channel(b, shift)) <= 1);
    },
  },
  {
    name: 'Sorting equal values',
    matches: (finding, { source }) =>
      finding.area === 'series' &&
      finding.problem === 'channel' &&
      /\barray\.sort(_indices)?\s*\(/.test(source),
  },
];

/** The names of the §5 rows that explain `finding`, in the table's order. */
export function tagsOf(
  finding: Finding,
  context: TagContext,
  known: readonly KnownDifference[] = KNOWN_DIFFERENCES,
): string[] {
  return known.filter((row) => row.matches(finding, context)).map((row) => row.name);
}

// MARK: Building

/** A script as the harness was given it. */
export interface ScriptInput {
  readonly name: string;
  readonly group: string;
  readonly source: string;
}

function troubleOf(record: EngineRecord): string | null {
  for (const { step, result } of record.steps) {
    if (result.kind === 'failed') return `${result.code} at ${step}`;
    if (result.error !== null) return `error ${result.error.code} at ${step}`;
  }
  return null;
}

function sideOf(record: EngineRecord): ScriptSide {
  const last = record.steps.at(-1)?.output ?? null;
  const strategy = record.steps.some((step) => step.output?.strategy != null);
  return {
    compile: record.compile,
    outcome: record.outcome,
    trouble: troubleOf(record),
    compileMs: record.compileMs,
    runMs: record.runMs,
    drawings:
      last === null
        ? 0
        : last.hlines.length +
          last.lines.length +
          last.labels.length +
          last.boxes.length +
          last.tables.length +
          last.linefills.length +
          last.polylines.length,
    alerts: record.steps.reduce((sum, step) => sum + step.alerts.length, 0),
    trades: strategy ? (last?.strategy?.trades.length ?? 0) : null,
  };
}

/** Compares and tags one script's two records. */
export function scriptReport(
  script: ScriptInput,
  a: EngineRecord,
  b: EngineRecord,
  known: readonly KnownDifference[] = KNOWN_DIFFERENCES,
): ScriptReport {
  const comparison = compareRecords(a, b);
  const context: TagContext = { source: script.source, a, b };
  return {
    name: script.name,
    group: script.group,
    a: sideOf(a),
    b: sideOf(b),
    series: comparison.series,
    findings: comparison.findings.map((finding) => ({
      ...finding,
      tags: tagsOf(finding, context, known),
    })),
  };
}

/** The whole report over the scripts' reports. */
export function parityReport(
  run: {
    readonly engines: { readonly a: string; readonly b: string };
    readonly bars: number;
    readonly seed: number | null;
  },
  scripts: readonly ScriptReport[],
): ParityReport {
  const differing = scripts.filter((script) => script.findings.length > 0);
  return {
    ...run,
    steps: STEPS,
    tolerance: TOLERANCE,
    totals: {
      scripts: scripts.length,
      same: scripts.length - differing.length,
      differing: differing.length,
      unexplained: differing.filter(hasUnexplained).length,
    },
    scripts,
  };
}

function hasUnexplained(script: ScriptReport): boolean {
  return script.findings.some((finding) => finding.tags.length === 0);
}

// MARK: Markdown

/** Text safe inside a table cell or a list item: no pipes, no line breaks. */
function cell(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll(/\s*\n\s*/g, ' ');
}

const MESSAGE_LENGTH = 160;

function shorten(text: string): string {
  return text.length <= MESSAGE_LENGTH ? text : `${text.slice(0, MESSAGE_LENGTH - 1)}…`;
}

function hex(color: number): string {
  return `#${color.toString(16).toUpperCase().padStart(8, '0')}`;
}

/** A value as the report writes it: `na` for `null`, colours in hex, text quoted. */
export function formatValue(value: Json, name = ''): string {
  if (value === null) return 'na';
  if (typeof value === 'number') {
    return isColorName(name) && Number.isInteger(value) ? hex(value) : String(value);
  }
  return JSON.stringify(value);
}

function gap(value: number): string {
  return value === 0 ? '0' : value.toExponential(1);
}

function codes(list: readonly string[]): string {
  const shown = list.slice(0, 3).join(', ');
  return list.length > 3 ? `${shown}, …` : shown;
}

function compileCell(record: CompileRecord): string {
  switch (record.kind) {
    case 'threw':
      return 'threw';
    case 'timeout':
      return 'timed out';
    case 'compiled':
      if (!record.ok) return `errors: ${codes(record.codes)}`;
      return record.codes.length === 0 ? 'ok' : `ok, ${codes(record.codes)}`;
  }
}

function outcomeText(outcome: Outcome): string {
  switch (outcome.kind) {
    case 'ran':
      return 'ran';
    case 'invalid':
      return `invalid: ${outcome.code}`;
    case 'threw':
      return `threw at ${outcome.at}`;
    case 'timeout':
      return `timed out at ${outcome.at}`;
  }
}

function runCell(side: ScriptSide): string {
  const outcome = outcomeText(side.outcome);
  return side.trouble === null ? outcome : `${outcome}, ${side.trouble}`;
}

function seriesCell(script: ScriptReport): string {
  const { outputs, same, worstRel } = script.series;
  if (outputs === 0) return '—';
  const worst = worstRel === null || worstRel === 0 ? '' : ` (rel ≤ ${gap(worstRel)})`;
  return `${same} of ${outputs}${worst}`;
}

function drawingsCell(script: ScriptReport): string {
  const kinds = [
    ...new Set(script.findings.flatMap((f) => (f.area === 'drawing' ? [f.kind] : []))),
  ];
  if (kinds.length > 0) return `differ: ${kinds.join(', ')}`;
  return script.a.drawings === 0 && script.b.drawings === 0 ? '—' : `same (${script.a.drawings})`;
}

function alertsCell(script: ScriptReport): string {
  const steps = new Set(script.findings.flatMap((f) => (f.area === 'alert' ? f.steps : [])));
  if (steps.size > 0) return `differ at ${steps.size} of ${STEPS.length} steps`;
  return script.a.alerts === 0 && script.b.alerts === 0 ? '—' : `same (${script.a.alerts})`;
}

function tradesCell(script: ScriptReport): string {
  if (script.findings.some((f) => f.area === 'strategy')) return 'differ';
  return script.a.trades === null && script.b.trades === null ? '—' : `same (${script.a.trades})`;
}

function ms(value: number): string {
  return `${fixed(value, 0)} ms`;
}

/** How bad a script's differences are: a different outcome, then unexplained, then all. */
function rank(script: ScriptReport): readonly number[] {
  const broken = script.findings.some((f) => f.area === 'compile' || f.area === 'outcome');
  const unexplained = script.findings.filter((f) => f.tags.length === 0).length;
  return [broken ? 1 : 0, unexplained, script.findings.length];
}

/** The scripts with differences, worst first; ties by name. */
export function worstFirst(scripts: readonly ScriptReport[]): ScriptReport[] {
  return scripts
    .filter((script) => script.findings.length > 0)
    .sort((x, y) => {
      const p = rank(x);
      const q = rank(y);
      for (let index = 0; index < p.length; index += 1) {
        const order = (q[index] ?? 0) - (p[index] ?? 0);
        if (order !== 0) return order;
      }
      return x.name.localeCompare(y.name) || x.group.localeCompare(y.group);
    });
}

function outputName(key: OutputKey): string {
  const nth = key.ordinal === 0 ? '' : ` (${key.ordinal + 1})`;
  return key.title === null ? `${key.kind}, untitled${nth}` : `${key.kind} "${key.title}"${nth}`;
}

function where(finding: Finding): string {
  const { steps } = finding;
  if (steps.length === 0) return '';
  if (steps.length === STEPS.length) return ' At every step.';
  return ` At ${steps.join(', ')}.`;
}

function pair(a: Json, b: Json, name: string): string {
  return `A ${formatValue(a, name)}, B ${formatValue(b, name)}`;
}

function compileText(record: CompileRecord): string {
  return record.kind === 'compiled'
    ? compileCell(record)
    : `${compileCell(record)}: ${record.message}`;
}

function outcomeDetail(outcome: Outcome): string {
  const text = outcomeText(outcome);
  return outcome.kind === 'threw' || outcome.kind === 'timeout'
    ? `${text} (${shorten(outcome.message)})`
    : text;
}

/** One finding as a sentence of the report. */
export function describe(finding: Finding): string {
  switch (finding.area) {
    case 'compile':
      return finding.problem === 'outcome'
        ? `**Compile**: A ${compileText(finding.a)}; B ${compileText(finding.b)}.`
        : `**Compile**: the diagnostics differ: A ${compileCell(finding.a)}; B ${compileCell(finding.b)}.`;
    case 'outcome':
      return `**Run**: A ${outcomeDetail(finding.a)}; B ${outcomeDetail(finding.b)}.`;
    case 'run': {
      const what = {
        result: 'the answer',
        error: 'a script error',
        rebuilt: '`rebuilt`',
        sync: 'the output store in sync',
      }[finding.problem];
      return `**Run**, ${what}: ${pair(finding.a, finding.b, '')} (at ${finding.step}).${where(finding)}`;
    }
    case 'series':
      return describeSeries(finding);
    case 'drawing':
      return finding.problem === 'count'
        ? `**Drawings**, ${finding.kind}: A has ${finding.a}, B ${finding.b} (at ${finding.step}).${where(finding)}`
        : `**Drawings**, ${finding.kind} \`${finding.field}\`: ${plural(finding.pairs, 'pair differs', 'pairs differ')} first here; the first, #${finding.index}: ${pair(finding.a, finding.b, finding.field)} (at ${finding.step}).${where(finding)}`;
    case 'alert':
      return finding.problem === 'count'
        ? `**Alerts**: A fired ${finding.a}, B ${finding.b} (at ${finding.step}).${where(finding)}`
        : `**Alerts**, \`${finding.field}\`: ${plural(finding.pairs, 'event differs', 'events differ')}; the first, #${finding.index}: ${pair(finding.a, finding.b, '')} (at ${finding.step}).${where(finding)}`;
    case 'strategy':
      return describeStrategy(finding);
  }
}

function describeSeries(finding: SeriesFinding): string {
  const name = outputName(finding.output);
  const at = `(at ${finding.step}).${where(finding)}`;
  switch (finding.problem) {
    case 'missing':
      return `**Series** ${name}: only on ${finding.missingOn === 'a' ? 'B' : 'A'}.${where(finding)}`;
    case 'bars':
      return `**Series** ${name}: A has ${finding.a} bars, B ${finding.b} ${at}`;
    case 'field':
      return `**Series** ${name}, \`${finding.field}\`: ${pair(finding.a, finding.b, finding.field)} ${at}`;
    case 'channel': {
      const { worst } = finding;
      const values = pair(worst.a, worst.b, finding.channel);
      const rel = worst.rel === null ? '' : ` (rel ${gap(worst.rel)})`;
      const size = worst.abs === null ? '' : `, gap ${gap(worst.abs)}${rel}`;
      const counted = finding.compared === 'tolerance' ? 'outside the tolerance' : 'differ';
      const label = finding.compared === 'tolerance' ? 'worst' : 'first';
      return (
        `**Series** ${name}, \`${finding.channel}\`: ${plural(finding.outside, 'bar', 'bars')} ` +
        `${counted}; ${label} at bar ${worst.bar} (${finding.step}): ${values}${size}.${where(finding)}`
      );
    }
  }
}

function describeStrategy(finding: StrategyFinding): string {
  const at = `(at ${finding.step}).${where(finding)}`;
  switch (finding.problem) {
    case 'report':
      return `**Strategy**: a report on ${finding.a ? 'A' : 'B'} only ${at}`;
    case 'count':
      return `**Strategy**, ${listName(finding.list)}: A has ${finding.a}, B ${finding.b} ${at}`;
    case 'field':
      return (
        `**Strategy**, ${listName(finding.list)} \`${finding.field}\`: ` +
        `${plural(finding.pairs, 'differs', 'differ')} first here; the first, #${finding.index}: ` +
        `${pair(finding.a, finding.b, '')} ${at}`
      );
  }
}

function listName(list: 'trades' | 'openTrades'): string {
  return list === 'openTrades' ? 'open trades' : 'trades';
}

function walkName(seed: number | null): string {
  return seed === null ? 'the corpus walk' : `the walk of seed ${seed}`;
}

/** `parity.md`: the summary table, then one section per script with differences, worst first. */
export function renderMarkdown(report: ParityReport): string {
  const { a, b } = report.engines;
  const { totals } = report;
  const lines: string[] = [
    `# Pine engine parity: ${a} (A) against ${b} (B)`,
    '',
    `${totals.scripts} scripts on ${report.bars} closed hourly bars (${walkName(report.seed)}), each ` +
      `run through ${report.steps.length} steps: ${report.steps.join(', ')}. Numbers agree when ` +
      `|a − b| ≤ max(${report.tolerance.relative} × |b|, ${report.tolerance.absolute}); colours, ` +
      'text, flags and bar indices must be equal. Outputs are matched by kind, title and order.',
    '',
    `**Same on both: ${totals.same} of ${totals.scripts}.** Differing: ${totals.differing}, of ` +
      `which ${totals.differing - totals.unexplained} only in ways docs/pine-ts.md §5 lists.`,
    '',
    '| Script | Group | Compile A | Compile B | Run A | Run B | Series same | Drawings | Alerts | Trades | Time A | Time B |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const script of report.scripts) {
    const cells = [
      script.name,
      script.group,
      compileCell(script.a.compile),
      compileCell(script.b.compile),
      runCell(script.a),
      runCell(script.b),
      seriesCell(script),
      drawingsCell(script),
      alertsCell(script),
      tradesCell(script),
      ms(script.a.runMs),
      ms(script.b.runMs),
    ];
    lines.push(`| ${cells.map(cell).join(' | ')} |`);
  }
  const differing = worstFirst(report.scripts);
  if (differing.length > 0) {
    lines.push('', '## Differences, worst first');
    for (const script of differing) {
      const unexplained = script.findings.filter((f) => f.tags.length === 0).length;
      lines.push(
        '',
        `### ${cell(script.name)} (${cell(script.group)})`,
        '',
        `${plural(script.findings.length, 'finding', 'findings')}, ` + `${unexplained} not in §5.`,
        '',
      );
      for (const finding of script.findings) {
        const tags = finding.tags.length === 0 ? '' : ` _§5: ${finding.tags.join('; ')}_`;
        lines.push(`- ${cell(describe(finding))}${tags}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}
