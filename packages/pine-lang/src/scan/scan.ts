import type {
  AlertFrequency,
  CommissionType,
  Declaration,
  Diagnostic,
  QuantityType,
  ScriptType,
  SourceRange,
  StrategySettings,
} from '@md/protocol/pine';
import { lex, type Token } from '../lexer/index.ts';
import {
  bindActiveExpr,
  buildConstantEnvironment,
  collectReassignedNames,
  evalConstant,
  readDottedName,
  tokenName,
} from './expr.ts';
import type {
  ArgumentSpan,
  CallSite,
  ConstValue,
  EnumMember,
  OutputSite,
  OutputSiteKind,
  ScannedAlertSite,
  ScannedInput,
  ScanOptions,
  ScanResult,
  Statement,
} from './types.ts';

const ZERO_RANGE: SourceRange = {
  start: { line: 1, column: 1, offset: 0 },
  end: { line: 1, column: 1, offset: 0 },
};

/** PineTS's own version-line regular expression (§4.a rule 1, §4.b.1). */
const PINE_VERSION_RE = /^\s*\/\/\s*@version\s*=\s*(\d+)\s*$/im;

const COMMON_ARGUMENTS: ReadonlySet<string> = new Set([
  'calc_bars_count',
  'timeframe',
  'timeframe_gaps',
  'title',
  'shorttitle',
  'overlay',
  'format',
  'precision',
  'max_bars_back',
  'max_lines_count',
  'max_labels_count',
  'max_boxes_count',
  'max_polylines_count',
  'behind_chart',
  'explicit_plot_zorder',
  'dynamic_requests',
  'scale',
  'backadjustment',
]);

const STRATEGY_ARGUMENTS: ReadonlySet<string> = new Set([
  'use_bar_magnifier',
  'fill_orders_on_standard_ohlc',
  'backtest_fill_limits_assumption',
  'risk_free_rate',
  'initial_capital',
  'default_qty_type',
  'default_qty_value',
  'commission_type',
  'commission_value',
  'slippage',
  'pyramiding',
  'currency',
  'process_orders_on_close',
  'calc_on_order_fills',
  'calc_on_every_tick',
  'close_entries_rule',
  'margin_long',
  'margin_short',
]);

/** PineTS namespaces checked by rule 7 (`syminfo` is intentionally excluded). */
const PINETS_NAMESPACES: ReadonlySet<string> = new Set([
  'ta',
  'math',
  'str',
  'array',
  'map',
  'matrix',
  'request',
  'input',
  'strategy',
  'label',
  'line',
  'box',
  'table',
  'linefill',
  'polyline',
  'color',
  'chart',
  'timeframe',
  'ticker',
  'log',
  'runtime',
]);

const SHARED_OUTPUT_CALLEES: Readonly<Record<string, OutputSiteKind | 'drop'>> = {
  plot: 'plot',
  hline: 'hline',
  fill: 'fill',
  'strategy.exit': 'drop',
};

const PER_CALLEE_OUTPUT_KINDS: Readonly<Record<string, OutputSiteKind>> = {
  plotshape: 'marker',
  plotchar: 'marker',
  plotarrow: 'arrow',
  plotcandle: 'candle',
  plotbar: 'candle',
  bgcolor: 'background',
  barcolor: 'bar_color',
};

const QUALIFIERS: ReadonlySet<string> = new Set(['simple', 'series', 'const']);

function makeError(
  code: string,
  category: Diagnostic['category'],
  message: string,
  range: SourceRange,
): Diagnostic {
  return { code, severity: 'error', category, message, range };
}

function extractPineVersion(source: string): number | null {
  const match = PINE_VERSION_RE.exec(source);
  if (match === null || match[1] === undefined) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function splitStatementsAndDepths(tokens: readonly Token[]): {
  statements: Statement[];
  depths: number[];
} {
  const statements: Statement[] = [];
  const depths = new Array<number>(tokens.length).fill(0);
  let depth = 0;
  let current: Token[] = [];
  let startIndex = 0;
  let stmtDepth = 0;

  const flush = (): void => {
    if (current.length > 0) {
      statements.push({ tokens: current, startIndex, depth: stmtDepth });
      current = [];
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === undefined) continue;
    if (tok.kind === 'indent') {
      flush();
      depth += 1;
      depths[i] = depth;
    } else if (tok.kind === 'dedent') {
      flush();
      depth = Math.max(0, depth - 1);
      depths[i] = depth;
    } else if (tok.kind === 'newline' || tok.kind === 'eof') {
      depths[i] = depth;
      flush();
    } else {
      depths[i] = depth;
      if (current.length === 0) {
        startIndex = i;
        stmtDepth = depth;
      }
      current.push(tok);
    }
  }
  flush();
  return { statements, depths };
}

function findMatchingRightParen(tokens: readonly Token[], openParenIndex: number): number | null {
  let bracketDepth = 1;
  for (let j = openParenIndex + 1; j < tokens.length; j++) {
    const tok = tokens[j];
    if (tok === undefined || tok.kind === 'eof') return null;
    if (tok.kind === 'left_paren' || tok.kind === 'left_bracket') {
      bracketDepth += 1;
    } else if (tok.kind === 'right_paren') {
      if (bracketDepth === 1) return j;
      bracketDepth -= 1;
    } else if (tok.kind === 'right_bracket') {
      bracketDepth -= 1;
      if (bracketDepth === 0) return null;
    }
  }
  return null;
}

function splitArguments(
  tokens: readonly Token[],
  openParenIndex: number,
  closeParenIndex: number | null,
): ArgumentSpan[] {
  const endLimit = closeParenIndex ?? tokens.length;
  const rawSlices: Token[][] = [];
  let current: Token[] = [];
  let bracketDepth = 1;

  for (let i = openParenIndex + 1; i < endLimit; i++) {
    const tok = tokens[i];
    if (tok === undefined || tok.kind === 'eof') break;
    if (tok.kind === 'left_paren' || tok.kind === 'left_bracket') {
      bracketDepth += 1;
      current.push(tok);
    } else if (tok.kind === 'right_paren' || tok.kind === 'right_bracket') {
      bracketDepth = Math.max(1, bracketDepth - 1);
      current.push(tok);
    } else if (tok.kind === 'comma' && bracketDepth === 1) {
      rawSlices.push(current);
      current = [];
    } else {
      current.push(tok);
    }
  }
  if (current.length > 0) {
    rawSlices.push(current);
  }

  const args: ArgumentSpan[] = [];
  for (const slice of rawSlices) {
    if (slice.length === 0) continue;
    const first = slice[0];
    const firstName = tokenName(first);
    if (first !== undefined && firstName !== null && slice[1]?.kind === 'assign') {
      args.push({
        name: firstName,
        nameRange: first.range,
        valueTokens: slice.slice(2),
      });
    } else {
      args.push({
        name: null,
        nameRange: null,
        valueTokens: slice,
      });
    }
  }
  return args;
}

function collectCalls(tokens: readonly Token[], depths: readonly number[]): CallSite[] {
  const calls: CallSite[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const first = tokens[i];
    const firstName = tokenName(first);
    if (first === undefined || firstName === null) continue;
    if (i > 0 && tokens[i - 1]?.kind === 'dot') continue;

    const parts: string[] = [firstName];
    let lastPartIdx = i;
    while (tokens[lastPartIdx + 1]?.kind === 'dot') {
      const nextName = tokenName(tokens[lastPartIdx + 2]);
      if (nextName === null) break;
      parts.push(nextName);
      lastPartIdx += 2;
    }

    const openParenIndex = lastPartIdx + 1;
    if (tokens[openParenIndex]?.kind !== 'left_paren') continue;

    const closeParenIndex = findMatchingRightParen(tokens, openParenIndex);
    // A call followed by `=>` after its `)` is a function definition, not a call.
    if (closeParenIndex !== null && tokens[closeParenIndex + 1]?.kind === 'arrow') {
      continue;
    }

    const lastPartToken = tokens[lastPartIdx];
    const calleeRange: SourceRange =
      lastPartToken !== undefined
        ? { start: first.range.start, end: lastPartToken.range.end }
        : first.range;

    calls.push({
      parts,
      name: parts.join('.'),
      calleeRange,
      startIndex: i,
      openParenIndex,
      closeParenIndex,
      depth: depths[i] ?? 0,
      arguments: splitArguments(tokens, openParenIndex, closeParenIndex),
    });
  }
  return calls;
}

/** Rule 3: top-level `enum NAME` or `export enum NAME` followed by an indented member block. */
function collectEnums(statements: readonly Statement[]): Map<string, readonly EnumMember[]> {
  const enums = new Map<string, readonly EnumMember[]>();
  for (let i = 0; i < statements.length; i++) {
    const stmt = statements[i];
    if (stmt === undefined || stmt.depth !== 0) continue;

    let enumName: string | null = null;
    if (
      stmt.tokens.length === 2 &&
      stmt.tokens[0]?.kind === 'identifier' &&
      stmt.tokens[0].value === 'enum' &&
      stmt.tokens[1]?.kind === 'identifier'
    ) {
      enumName = stmt.tokens[1].value;
    } else if (
      stmt.tokens.length === 3 &&
      stmt.tokens[0]?.kind === 'identifier' &&
      stmt.tokens[0].value === 'export' &&
      stmt.tokens[1]?.kind === 'identifier' &&
      stmt.tokens[1].value === 'enum' &&
      stmt.tokens[2]?.kind === 'identifier'
    ) {
      enumName = stmt.tokens[2].value;
    }
    if (enumName === null) continue;

    const nextStmt = statements[i + 1];
    if (nextStmt === undefined || nextStmt.depth < 1) continue;

    const members: EnumMember[] = [];
    let j = i + 1;
    while (j < statements.length) {
      const bodyStmt = statements[j];
      if (bodyStmt === undefined || bodyStmt.depth < 1) break;
      if (bodyStmt.depth === 1) {
        const m0 = bodyStmt.tokens[0];
        if (bodyStmt.tokens.length === 1 && m0?.kind === 'identifier') {
          members.push({ name: m0.value, title: m0.value });
        } else if (
          bodyStmt.tokens.length === 3 &&
          m0?.kind === 'identifier' &&
          bodyStmt.tokens[1]?.kind === 'assign' &&
          bodyStmt.tokens[2]?.kind === 'string'
        ) {
          members.push({ name: m0.value, title: bodyStmt.tokens[2].value });
        }
      }
      j += 1;
    }
    enums.set(enumName, members);
  }
  return enums;
}

function defaultStrategySettings(): StrategySettings {
  return {
    initialCapital: 1_000_000,
    quantityType: 'fixed',
    quantityValue: 1,
    commissionType: 'percent',
    commissionValue: 0,
    slippage: 0,
    pyramiding: 1,
    currency: null,
    processOrdersOnClose: false,
    calcOnEveryTick: false,
  };
}

function defaultDeclaration(pineVersion: number | null): Declaration {
  return {
    scriptType: 'indicator',
    pineVersion,
    title: '',
    shortTitle: null,
    overlay: false,
    format: null,
    precision: null,
    maxBarsBack: null,
    maxLinesCount: null,
    maxLabelsCount: null,
    maxBoxesCount: null,
    maxPolylinesCount: null,
    behindChart: null,
    strategy: null,
  };
}

function isScriptType(name: string): name is ScriptType {
  return name === 'indicator' || name === 'strategy' || name === 'library';
}

function quantityTypeOf(text: string): QuantityType {
  if (text === 'strategy.cash') return 'cash';
  if (text === 'strategy.percent_of_equity') return 'percent_of_equity';
  return 'fixed';
}

function commissionTypeOf(text: string): CommissionType {
  if (text === 'strategy.commission.cash_per_order') return 'cash_per_order';
  if (text === 'strategy.commission.cash_per_contract') return 'cash_per_contract';
  return 'percent';
}

function numericValue(val: ConstValue): number | null {
  return val.kind === 'int' || val.kind === 'float' ? val.value : null;
}

interface DeclarationCall {
  readonly scriptType: ScriptType;
  readonly range: SourceRange;
  readonly arguments: readonly ArgumentSpan[];
}

/** Rule 2: top-level `indicator()`, `strategy()` or `library()` calls. */
function scanDeclaration(
  statements: readonly Statement[],
  pineVersion: number | null,
  constEnv: ReadonlyMap<string, ConstValue>,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
  diagnostics: Diagnostic[],
): Declaration {
  const decls: DeclarationCall[] = [];
  for (const stmt of statements) {
    if (stmt.depth !== 0 || stmt.tokens.length < 3) continue;
    const head = stmt.tokens[0];
    if (head?.kind !== 'identifier' || !isScriptType(head.value)) continue;
    if (stmt.tokens[1]?.kind !== 'left_paren') continue;
    const closeIdx = findMatchingRightParen(stmt.tokens, 1);
    if (closeIdx !== stmt.tokens.length - 1) continue;
    decls.push({
      scriptType: head.value,
      range: head.range,
      arguments: splitArguments(stmt.tokens, 1, closeIdx),
    });
  }

  if (decls.length !== 1) {
    diagnostics.push(
      makeError(
        'PINE3001',
        'semantic',
        'A script must contain exactly one indicator(), strategy(), or library() declaration.',
        decls[0]?.range ?? ZERO_RANGE,
      ),
    );
  }

  const first = decls[0];
  if (first === undefined) {
    return defaultDeclaration(pineVersion);
  }

  let title = '';
  const firstArg = first.arguments[0];
  let validTitle = false;
  if (firstArg !== undefined && (firstArg.name === null || firstArg.name === 'title')) {
    const val = evalConstant(firstArg.valueTokens, constEnv, enums);
    if (val !== null && val.kind === 'string') {
      title = val.value;
      validTitle = true;
    }
  }
  if (!validTitle) {
    diagnostics.push(
      makeError(
        'PINE3002',
        'semantic',
        `${first.scriptType}() title must be a constant string.`,
        first.range,
      ),
    );
  }

  let shortTitle: string | null = null;
  let overlay = false;
  let format: string | null = null;
  let precision: number | null = null;
  let maxBarsBack: number | null = null;
  let maxLinesCount: number | null = null;
  let maxLabelsCount: number | null = null;
  let maxBoxesCount: number | null = null;
  let maxPolylinesCount: number | null = null;
  let behindChart: boolean | null = null;
  const strategy: StrategySettings | null =
    first.scriptType === 'strategy' ? defaultStrategySettings() : null;

  for (const arg of first.arguments) {
    if (arg.name === null) continue;
    const supported =
      COMMON_ARGUMENTS.has(arg.name) ||
      (first.scriptType === 'strategy' && STRATEGY_ARGUMENTS.has(arg.name));
    if (!supported) {
      const range = arg.nameRange ?? arg.valueTokens[0]?.range ?? first.range;
      diagnostics.push(
        makeError(
          'PINE9001',
          'unsupported',
          `Unsupported ${first.scriptType}() argument '${arg.name}'.`,
          range,
        ),
      );
      continue;
    }
    const val = evalConstant(arg.valueTokens, constEnv, enums);
    if (val === null) continue;
    switch (arg.name) {
      case 'shorttitle':
        if (val.kind === 'string') shortTitle = val.value;
        break;
      case 'overlay':
        if (val.kind === 'bool') overlay = val.value;
        break;
      case 'format':
        if (val.kind === 'string') format = val.value;
        break;
      case 'precision':
        if (val.kind === 'int') precision = val.value;
        break;
      case 'max_bars_back':
        if (val.kind === 'int') maxBarsBack = val.value;
        break;
      case 'max_lines_count':
        if (val.kind === 'int') maxLinesCount = val.value;
        break;
      case 'max_labels_count':
        if (val.kind === 'int') maxLabelsCount = val.value;
        break;
      case 'max_boxes_count':
        if (val.kind === 'int') maxBoxesCount = val.value;
        break;
      case 'max_polylines_count':
        if (val.kind === 'int') maxPolylinesCount = val.value;
        break;
      case 'behind_chart':
        if (val.kind === 'bool') behindChart = val.value;
        break;
      default:
        if (strategy !== null) {
          applyStrategyArgument(arg.name, val, strategy);
        }
        break;
    }
  }

  return {
    scriptType: first.scriptType,
    pineVersion,
    title,
    shortTitle,
    overlay,
    format,
    precision,
    maxBarsBack,
    maxLinesCount,
    maxLabelsCount,
    maxBoxesCount,
    maxPolylinesCount,
    behindChart,
    strategy,
  };
}

function applyStrategyArgument(name: string, val: ConstValue, strategy: StrategySettings): void {
  const num = numericValue(val);
  switch (name) {
    case 'initial_capital':
      if (num !== null && num > 0) strategy.initialCapital = num;
      break;
    case 'default_qty_type':
      if (val.kind === 'string') strategy.quantityType = quantityTypeOf(val.value);
      break;
    case 'default_qty_value':
      if (num !== null && num >= 0) strategy.quantityValue = num;
      break;
    case 'commission_type':
      if (val.kind === 'string') strategy.commissionType = commissionTypeOf(val.value);
      break;
    case 'commission_value':
      if (num !== null && num >= 0) strategy.commissionValue = num;
      break;
    case 'slippage':
      if (num !== null && num >= 0 && num < 1e6) strategy.slippage = Math.trunc(num);
      break;
    case 'pyramiding':
      if (num !== null && num >= 0 && num < 1e6) strategy.pyramiding = Math.trunc(num);
      break;
    case 'currency':
      if (val.kind === 'string') strategy.currency = val.value;
      break;
    case 'process_orders_on_close':
      if (val.kind === 'bool') strategy.processOrdersOnClose = val.value;
      break;
    case 'calc_on_every_tick':
      if (val.kind === 'bool') strategy.calcOnEveryTick = val.value;
      break;
    default:
      break;
  }
}

function findArg(
  parameter: string,
  position: number,
  args: readonly ArgumentSpan[],
): ArgumentSpan | undefined {
  const named = args.find((a) => a.name === parameter);
  if (named !== undefined) return named;
  let pos = 0;
  for (const arg of args) {
    if (arg.name !== null) continue;
    if (pos === position) return arg;
    pos += 1;
  }
  return undefined;
}

function isIntLiteralTokens(tokens: readonly Token[]): boolean {
  if (tokens.length === 1) {
    const t0 = tokens[0];
    return t0 !== undefined && t0.kind === 'number' && t0.isInteger;
  }
  if (tokens.length === 2) {
    const t0 = tokens[0];
    const t1 = tokens[1];
    return t0?.kind === 'minus' && t1 !== undefined && t1.kind === 'number' && t1.isInteger;
  }
  return false;
}

function parseEnumOptions(tokens: readonly Token[]): readonly string[] | null {
  if (tokens.length < 2) return null;
  if (tokens[0]?.kind !== 'left_bracket' || tokens[tokens.length - 1]?.kind !== 'right_bracket') {
    return null;
  }
  const inner = tokens.slice(1, -1);
  if (inner.length === 0) return [];
  const options: string[] = [];
  let slice: Token[] = [];
  let depth = 0;
  for (const tok of inner) {
    if (tok.kind === 'left_paren' || tok.kind === 'left_bracket') {
      depth += 1;
      slice.push(tok);
    } else if (tok.kind === 'right_paren' || tok.kind === 'right_bracket') {
      depth = Math.max(0, depth - 1);
      slice.push(tok);
    } else if (tok.kind === 'comma' && depth === 0) {
      const name = readDottedName(slice);
      if (name === null) return null;
      options.push(name);
      slice = [];
    } else {
      slice.push(tok);
    }
  }
  if (slice.length > 0) {
    const name = readDottedName(slice);
    if (name === null) return null;
    options.push(name);
  }
  return options;
}

function isIfOrElseHeader(stmt: Statement | undefined): boolean {
  const first = stmt?.tokens[0];
  return first?.kind === 'if' || first?.kind === 'else';
}

/** Rule 4: top-level and top-level `if`/`else`-chain declarations whose whole value is `input*()`. */
function scanInputs(
  statements: readonly Statement[],
  constEnv: ReadonlyMap<string, ConstValue>,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
): ScannedInput[] {
  const inputs: ScannedInput[] = [];
  const declaredInputIds = new Set<string>();
  const blockStack: ('if' | 'other')[] = [];

  for (let i = 0; i < statements.length; i++) {
    const stmt = statements[i];
    if (stmt === undefined) continue;

    if (stmt.depth < blockStack.length) {
      blockStack.length = stmt.depth;
    } else if (stmt.depth > blockStack.length) {
      const header = statements[i - 1];
      const kind: 'if' | 'other' =
        stmt.depth === blockStack.length + 1 && isIfOrElseHeader(header) ? 'if' : 'other';
      blockStack.push(kind);
      while (blockStack.length < stmt.depth) {
        blockStack.push('other');
      }
    }

    if (blockStack.some((b) => b !== 'if')) continue;

    const scanned = matchInputStatement(stmt, constEnv, enums, declaredInputIds);
    if (scanned !== null) {
      inputs.push(scanned);
      declaredInputIds.add(scanned.id);
    }
  }
  return inputs;
}

function matchInputStatement(
  stmt: Statement,
  constEnv: ReadonlyMap<string, ConstValue>,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
  declaredInputIds: ReadonlySet<string>,
): ScannedInput | null {
  const tokens = stmt.tokens;
  let pos = 0;

  if (tokens[pos]?.kind === 'var' || tokens[pos]?.kind === 'varip') {
    pos += 1;
  }
  const qTok = tokens[pos];
  if (
    qTok?.kind === 'identifier' &&
    QUALIFIERS.has(qTok.value) &&
    tokens[pos + 1]?.kind !== 'assign'
  ) {
    pos += 1;
  }
  const typeTok = tokens[pos];
  if (
    typeTok !== undefined &&
    (typeTok.kind === 'type_keyword' || typeTok.kind === 'identifier') &&
    tokens[pos + 1]?.kind !== 'assign'
  ) {
    pos += 1;
  }

  const nameTok = tokens[pos];
  if (nameTok?.kind !== 'identifier' || tokens[pos + 1]?.kind !== 'assign') return null;

  const rhsStart = pos + 2;
  const inputTok = tokens[rhsStart];
  if (inputTok?.kind !== 'identifier' || inputTok.value !== 'input') return null;

  let callee: string;
  let range: SourceRange;
  let openParenIdx: number;

  if (tokens[rhsStart + 1]?.kind === 'left_paren') {
    callee = 'input';
    range = inputTok.range;
    openParenIdx = rhsStart + 1;
  } else if (tokens[rhsStart + 1]?.kind === 'dot') {
    const memberTok = tokens[rhsStart + 2];
    const memberName = tokenName(memberTok);
    if (memberTok === undefined || memberName === null) return null;
    if (tokens[rhsStart + 3]?.kind !== 'left_paren') return null;
    callee = `input.${memberName}`;
    range = { start: inputTok.range.start, end: memberTok.range.end };
    openParenIdx = rhsStart + 3;
  } else {
    return null;
  }

  const closeParenIdx = findMatchingRightParen(tokens, openParenIdx);
  if (closeParenIdx !== tokens.length - 1) return null;

  const args = splitArguments(tokens, openParenIdx, closeParenIdx);
  const defvalArg = findArg('defval', 0, args);
  const defaultIsIntLiteral = defvalArg !== undefined && isIntLiteralTokens(defvalArg.valueTokens);

  let enumDefault: string | null = null;
  let enumOptions: readonly string[] | null = null;
  if (callee === 'input.enum') {
    if (defvalArg !== undefined) {
      enumDefault = readDottedName(defvalArg.valueTokens);
    }
    const optionsArg = findArg('options', 2, args);
    if (optionsArg !== undefined) {
      enumOptions = parseEnumOptions(optionsArg.valueTokens);
    }
  }

  const activeArg = args.find((a) => a.name === 'active');
  let active: ScannedInput['active'] = null;
  let activeRange: SourceRange | null = null;
  if (activeArg !== undefined) {
    const start =
      activeArg.nameRange?.start ?? activeArg.valueTokens[0]?.range.start ?? range.start;
    const lastVal = activeArg.valueTokens[activeArg.valueTokens.length - 1];
    const end = lastVal?.range.end ?? activeArg.nameRange?.end ?? range.end;
    activeRange = { start, end };
    active = bindActiveExpr(activeArg.valueTokens, constEnv, enums, declaredInputIds);
  }

  return {
    id: nameTok.value,
    callee,
    defaultIsIntLiteral,
    enumDefault,
    enumOptions,
    active,
    activeRange,
    range,
  };
}

function parseAlertFrequency(tokens: readonly Token[]): AlertFrequency | null {
  let name: string | null = null;
  if (tokens.length === 1 && tokens[0]?.kind === 'string') {
    name = tokens[0].value;
  } else {
    name = readDottedName(tokens);
  }
  switch (name) {
    case 'alert.freq_all':
      return 'all';
    case 'alert.freq_once_per_bar':
      return 'once_per_bar';
    case 'alert.freq_once_per_bar_close':
      return 'once_per_bar_close';
    default:
      return null;
  }
}

function trimmedStringLiteral(arg: ArgumentSpan | undefined): string | null {
  if (arg === undefined || arg.valueTokens.length !== 1) return null;
  const tok = arg.valueTokens[0];
  if (tok?.kind !== 'string') return null;
  const trimmed = tok.value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Rule 5: `alert()` and `alertcondition()` call sites in source order. */
function scanAlertSites(calls: readonly CallSite[], diagnostics: Diagnostic[]): ScannedAlertSite[] {
  const sites: ScannedAlertSite[] = [];
  let alertCount = 0;
  let conditionCount = 0;

  for (const call of calls) {
    if (call.parts.length !== 1) continue;
    if (call.name === 'alert') {
      const freqArg = findArg('freq', 1, call.arguments);
      const frequency: AlertFrequency | null =
        freqArg === undefined ? 'once_per_bar' : parseAlertFrequency(freqArg.valueTokens);
      sites.push({
        frequency,
        isCondition: false,
        range: call.calleeRange,
        title: null,
        message: trimmedStringLiteral(findArg('message', 0, call.arguments)),
        pinetsId: `alert_${alertCount}`,
      });
      alertCount += 1;
    } else if (call.name === 'alertcondition') {
      if (call.depth > 0) {
        diagnostics.push(
          makeError(
            'PINE5007',
            'semantic',
            "alertcondition() can only be called in the script's global scope.",
            call.calleeRange,
          ),
        );
      }
      sites.push({
        frequency: 'all',
        isCondition: true,
        range: call.calleeRange,
        title: trimmedStringLiteral(findArg('title', 1, call.arguments)),
        message: trimmedStringLiteral(findArg('message', 2, call.arguments)),
        pinetsId: `alertcondition_${conditionCount}`,
      });
      conditionCount += 1;
    }
  }
  return sites;
}

/** Rule 6: output calls ordered by closing parenthesis position, with `strategy.exit` numbered then dropped. */
function scanOutputs(calls: readonly CallSite[]): OutputSite[] {
  const candidates: CallSite[] = [];
  for (const call of calls) {
    if (call.closeParenIndex === null) continue;
    const isShared =
      (call.parts.length === 1 &&
        (call.name === 'plot' || call.name === 'hline' || call.name === 'fill')) ||
      (call.parts.length === 2 && call.name === 'strategy.exit');
    const isPerCallee =
      call.parts.length === 1 && Object.hasOwn(PER_CALLEE_OUTPUT_KINDS, call.name);
    if (isShared || isPerCallee) {
      candidates.push(call);
    }
  }

  candidates.sort((a, b) => (a.closeParenIndex ?? 0) - (b.closeParenIndex ?? 0));

  let sharedIndex = 0;
  const perCalleeIndex = new Map<string, number>();
  const outputs: OutputSite[] = [];

  for (const call of candidates) {
    if (Object.hasOwn(SHARED_OUTPUT_CALLEES, call.name)) {
      const kind = SHARED_OUTPUT_CALLEES[call.name];
      const pinetsId = `#${sharedIndex}`;
      sharedIndex += 1;
      if (kind !== undefined && kind !== 'drop') {
        outputs.push({
          id: outputs.length,
          kind,
          callee: call.name,
          pinetsId,
          range: call.calleeRange,
        });
      }
    } else {
      const kind = PER_CALLEE_OUTPUT_KINDS[call.name];
      if (kind !== undefined) {
        const count = perCalleeIndex.get(call.name) ?? 0;
        perCalleeIndex.set(call.name, count + 1);
        outputs.push({
          id: outputs.length,
          kind,
          callee: call.name,
          pinetsId: `${call.name}#${count}`,
          range: call.calleeRange,
        });
      }
    }
  }

  return outputs;
}

/**
 * Collects every identifier declared by the script: variables, functions, `type`, `enum` and
 * `import ... as` aliases (for Rule 7 namespace shadowing).
 */
function collectScriptDeclaredNames(
  tokens: readonly Token[],
  statements: readonly Statement[],
): Set<string> {
  const declared = new Set<string>();

  // Variables, loop targets, tuple destructuring, and function definitions.
  let bracketDepth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === undefined) continue;
    if (tok.kind === 'left_paren' || tok.kind === 'left_bracket') {
      if (tok.kind === 'left_bracket' && bracketDepth === 0) {
        // Check tuple assignment `[a, b] = ...` or `for [i, x] in ...`
        let innerDepth = 1;
        let j = i + 1;
        while (j < tokens.length && innerDepth > 0) {
          const t = tokens[j];
          if (t === undefined || t.kind === 'eof') break;
          if (t.kind === 'left_bracket' || t.kind === 'left_paren') innerDepth += 1;
          else if (t.kind === 'right_bracket' || t.kind === 'right_paren') innerDepth -= 1;
          j += 1;
        }
        const afterBracket = tokens[j];
        const prevBefore = i > 0 ? tokens[i - 1]?.kind : undefined;
        if (
          innerDepth === 0 &&
          (afterBracket?.kind === 'assign' ||
            afterBracket?.kind === 'reassign' ||
            prevBefore === 'for')
        ) {
          for (let k = i + 1; k < j - 1; k++) {
            const member = tokens[k];
            if (member?.kind === 'identifier' && tokens[k - 1]?.kind !== 'dot') {
              declared.add(member.value);
            }
          }
        }
      }
      bracketDepth += 1;
      continue;
    }
    if (tok.kind === 'right_paren' || tok.kind === 'right_bracket') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (tok.kind === 'identifier') {
      const prev = i > 0 ? tokens[i - 1]?.kind : undefined;
      if (prev === 'dot') continue;
      const next = tokens[i + 1]?.kind;
      if (bracketDepth === 0 && (next === 'assign' || next === 'reassign')) {
        declared.add(tok.value);
      } else if (prev === 'for') {
        declared.add(tok.value);
      } else if (next === 'left_paren') {
        const closeIdx = findMatchingRightParen(tokens, i + 1);
        if (closeIdx !== null && tokens[closeIdx + 1]?.kind === 'arrow') {
          declared.add(tok.value);
        }
      }
    }
  }

  // `type NAME`, `export type NAME`, `enum NAME`, `export enum NAME`, `import ... [as ALIAS]`.
  for (const stmt of statements) {
    const t = stmt.tokens;
    const t0 = t[0];
    if (t0?.kind !== 'identifier') continue;
    if ((t0.value === 'type' || t0.value === 'enum') && t[1]?.kind === 'identifier') {
      declared.add(t[1].value);
    } else if (
      t0.value === 'export' &&
      t[1]?.kind === 'identifier' &&
      (t[1].value === 'type' || t[1].value === 'enum') &&
      t[2]?.kind === 'identifier'
    ) {
      declared.add(t[2].value);
    } else if (t0.value === 'import') {
      const len = t.length;
      const asTok = len >= 2 ? t[len - 2] : undefined;
      const aliasTok = len >= 2 ? t[len - 1] : undefined;
      if (asTok?.kind === 'identifier' && asTok.value === 'as' && aliasTok?.kind === 'identifier') {
        declared.add(aliasTok.value);
      } else if (
        len >= 4 &&
        t[1]?.kind === 'identifier' &&
        t[2]?.kind === 'slash' &&
        t[3]?.kind === 'identifier'
      ) {
        declared.add(t[3].value);
      }
    }
  }

  return declared;
}

/** Rule 7: unknown `NS.MEMBER(` calls on PineTS namespaces not shadowed by script declarations. */
function checkUnknownBuiltins(
  calls: readonly CallSite[],
  declaredNames: ReadonlySet<string>,
  knownMembers: ReadonlyMap<string, ReadonlySet<string>>,
  diagnostics: Diagnostic[],
): void {
  for (const call of calls) {
    if (call.parts.length !== 2) continue;
    const ns = call.parts[0] ?? '';
    const member = call.parts[1] ?? '';
    if (!PINETS_NAMESPACES.has(ns) || declaredNames.has(ns)) continue;
    const members = knownMembers.get(ns);
    if (members === undefined || !members.has(member)) {
      diagnostics.push(
        makeError(
          'PINE5006',
          'semantic',
          `${ns}.${member} is not a function PineTS runs.`,
          call.calleeRange,
        ),
      );
    }
  }
}

/** Rule 8: intrabar requests and visible-range reads. */
function scanFlags(
  tokens: readonly Token[],
  calls: readonly CallSite[],
): { usesIntrabars: boolean; readsVisibleRange: boolean } {
  let usesIntrabars = false;
  for (const call of calls) {
    if (
      call.parts.length === 2 &&
      (call.name === 'request.security_lower_tf' || call.name === 'request.footprint')
    ) {
      usesIntrabars = true;
      break;
    }
  }

  let readsVisibleRange = false;
  for (let i = 0; i + 2 < tokens.length; i++) {
    const t0 = tokens[i];
    const t1 = tokens[i + 1];
    const t2 = tokens[i + 2];
    if (
      t0?.kind === 'identifier' &&
      t0.value === 'chart' &&
      (i === 0 || tokens[i - 1]?.kind !== 'dot') &&
      t1?.kind === 'dot' &&
      t2?.kind === 'identifier' &&
      (t2.value === 'left_visible_bar_time' || t2.value === 'right_visible_bar_time')
    ) {
      readsVisibleRange = true;
      break;
    }
  }

  return { usesIntrabars, readsVisibleRange };
}

/**
 * Scans Pine source tokens for version, declaration, enums, inputs (with bound `active`
 * conditions), alert call sites, output call sites, unknown builtins and runtime flags (§4.a).
 * Pure and never throws.
 */
export function scan(source: string, options?: ScanOptions): ScanResult {
  const pineVersion = extractPineVersion(source);
  const { tokens } = lex(source);
  const { statements, depths } = splitStatementsAndDepths(tokens);
  const calls = collectCalls(tokens, depths);
  const diagnostics: Diagnostic[] = [];

  const enums = collectEnums(statements);
  const reassigned = collectReassignedNames(tokens);
  const constEnv = buildConstantEnvironment(statements, reassigned, enums);

  const declaration = scanDeclaration(statements, pineVersion, constEnv, enums, diagnostics);
  const inputs = scanInputs(statements, constEnv, enums);
  const alertSites = scanAlertSites(calls, diagnostics);
  const outputs = scanOutputs(calls);

  if (options?.knownMembers !== undefined) {
    const declaredNames = collectScriptDeclaredNames(tokens, statements);
    checkUnknownBuiltins(calls, declaredNames, options.knownMembers, diagnostics);
  }

  const { usesIntrabars, readsVisibleRange } = scanFlags(tokens, calls);

  return {
    pineVersion,
    declaration,
    diagnostics,
    enums,
    inputs,
    alertSites,
    outputs,
    usesIntrabars,
    readsVisibleRange,
  };
}
