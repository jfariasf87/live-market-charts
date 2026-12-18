import type { Token } from '../lexer/index.ts';
import type {
  ActiveBinaryOp,
  ActiveExpr,
  ActiveUnaryOp,
  ConstValue,
  EnumMember,
  Statement,
} from './types.ts';

/** PineTS / TradingView named colour palette (§4.d), packed as `0xRRGGBBAA`. */
export const NAMED_COLORS: Readonly<Record<string, number>> = {
  aqua: 0x00bc_d4ff,
  black: 0x363a_45ff,
  blue: 0x2962_ffff,
  fuchsia: 0xe040_fbff,
  gray: 0x787b_86ff,
  green: 0x4caf_50ff,
  lime: 0x00e6_76ff,
  maroon: 0x880e_4fff,
  navy: 0x311b_92ff,
  olive: 0x8080_00ff,
  orange: 0xff98_00ff,
  purple: 0x9c27_b0ff,
  red: 0xf236_45ff,
  silver: 0xb2b5_beff,
  teal: 0x0899_81ff,
  white: 0xffff_ffff,
  yellow: 0xfdd8_35ff,
};

const MATH_CONSTANTS: Readonly<Record<string, number>> = {
  'math.pi': Math.PI,
  'math.e': Math.E,
  'math.phi': (1 + Math.sqrt(5)) / 2,
  'math.rphi': (Math.sqrt(5) - 1) / 2,
};

/** Namespaces whose dotted members are Pine named constants (evaluate to their own text). */
const NAMED_CONSTANT_NAMESPACES: ReadonlySet<string> = new Set([
  'adjustment',
  'backadjustment',
  'barmerge',
  'currency',
  'dayofweek',
  'display',
  'dividends',
  'earnings',
  'extend',
  'font',
  'format',
  'location',
  'order',
  'position',
  'scale',
  'settlement_as_close',
  'shape',
  'size',
  'splits',
  'text',
  'xloc',
  'yloc',
]);

const EXACT_NAMED_CONSTANTS: ReadonlySet<string> = new Set([
  'alert.freq_all',
  'alert.freq_once_per_bar',
  'alert.freq_once_per_bar_close',
  'session.regular',
  'session.extended',
  'runtime.calculation.mode.alert',
  'runtime.calculation.mode.chart',
  'strategy.cash',
  'strategy.fixed',
  'strategy.percent_of_equity',
  'strategy.long',
  'strategy.short',
  'strategy.commission.percent',
  'strategy.commission.cash_per_order',
  'strategy.commission.cash_per_contract',
  'strategy.direction.all',
  'strategy.direction.long',
  'strategy.direction.short',
  'strategy.oca.cancel',
  'strategy.oca.none',
  'strategy.oca.reduce',
]);

const NAMED_CONSTANT_PREFIXES: readonly string[] = [
  'hline.style_',
  'label.style_',
  'line.style_',
  'plot.style_',
  'plot.linestyle_',
];

const REASSIGN_KINDS: ReadonlySet<Token['kind']> = new Set([
  'reassign',
  'plus_assign',
  'minus_assign',
  'star_assign',
  'slash_assign',
  'percent_assign',
]);

const QUALIFIERS: ReadonlySet<string> = new Set(['simple', 'series', 'const']);

const RESERVED_DECL_WORDS: ReadonlySet<string> = new Set([
  'enum',
  'type',
  'import',
  'export',
  'method',
]);

const MAX_EXPR_DEPTH = 128;

export function tokenName(token: Token | undefined): string | null {
  if (token !== undefined && (token.kind === 'identifier' || token.kind === 'type_keyword')) {
    return token.value;
  }
  return null;
}

/** Reads a dotted name (`a.b` or `a.b.c`, at least one dot) spanning all of `tokens`. */
export function readDottedName(tokens: readonly Token[]): string | null {
  if (tokens.length < 3 || tokens.length % 2 === 0) return null;
  const parts: string[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    const part = tokenName(tokens[i]);
    if (part === null) return null;
    parts.push(part);
    if (i + 1 < tokens.length && tokens[i + 1]?.kind !== 'dot') return null;
  }
  return parts.join('.');
}

function isNamedConstant(
  parts: readonly string[],
  full: string,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
): boolean {
  if (parts.length < 2) return false;
  const head = parts[0] ?? '';
  if (parts.length === 2) {
    const members = enums.get(head);
    if (members?.some((m) => m.name === parts[1])) {
      return true;
    }
  }
  if (NAMED_CONSTANT_NAMESPACES.has(head)) return true;
  if (EXACT_NAMED_CONSTANTS.has(full)) return true;
  for (const prefix of NAMED_CONSTANT_PREFIXES) {
    if (full.startsWith(prefix)) return true;
  }
  return false;
}

export function resolveDottedConstant(
  parts: readonly string[],
  enums: ReadonlyMap<string, readonly EnumMember[]>,
): ConstValue | null {
  if (parts.length < 2) return null;
  const full = parts.join('.');
  if (parts.length === 2 && parts[0] === 'color') {
    const member = parts[1] ?? '';
    const packed = Object.hasOwn(NAMED_COLORS, member) ? NAMED_COLORS[member] : undefined;
    return packed !== undefined ? { kind: 'color', value: packed } : null;
  }
  if (Object.hasOwn(MATH_CONSTANTS, full)) {
    const mathVal = MATH_CONSTANTS[full];
    if (mathVal !== undefined) return { kind: 'float', value: mathVal };
  }
  if (isNamedConstant(parts, full, enums)) {
    return { kind: 'string', value: full };
  }
  return null;
}

type ParsedExpr =
  | { readonly kind: 'int'; readonly value: number }
  | { readonly kind: 'float'; readonly value: number }
  | { readonly kind: 'bool'; readonly value: boolean }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'color'; readonly value: number }
  | { readonly kind: 'na' }
  | { readonly kind: 'name'; readonly parts: readonly string[] }
  | { readonly kind: 'unary'; readonly op: ActiveUnaryOp; readonly operand: ParsedExpr }
  | {
      readonly kind: 'binary';
      readonly op: ActiveBinaryOp;
      readonly left: ParsedExpr;
      readonly right: ParsedExpr;
    }
  | {
      readonly kind: 'ternary';
      readonly test: ParsedExpr;
      readonly whenTrue: ParsedExpr;
      readonly whenFalse: ParsedExpr;
    };

class ExprParser {
  private pos = 0;
  private depth = 0;
  private readonly tokens: readonly Token[];

  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  parse(): ParsedExpr | null {
    if (this.tokens.length === 0) return null;
    const expr = this.parseTernary();
    if (expr === null || this.pos !== this.tokens.length) return null;
    return expr;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private enter(): boolean {
    this.depth += 1;
    return this.depth <= MAX_EXPR_DEPTH;
  }

  private leave(): void {
    this.depth -= 1;
  }

  private parseTernary(): ParsedExpr | null {
    if (!this.enter()) return null;
    try {
      const test = this.parseOr();
      if (test === null) return null;
      if (this.peek()?.kind === 'question') {
        this.pos += 1;
        const thenBranch = this.parseTernary();
        if (thenBranch === null) return null;
        if (this.peek()?.kind !== 'colon') return null;
        this.pos += 1;
        const elseBranch = this.parseTernary();
        if (elseBranch === null) return null;
        return { kind: 'ternary', test, whenTrue: thenBranch, whenFalse: elseBranch };
      }
      return test;
    } finally {
      this.leave();
    }
  }

  private parseOr(): ParsedExpr | null {
    let left = this.parseAnd();
    if (left === null) return null;
    while (this.peek()?.kind === 'or') {
      this.pos += 1;
      const right = this.parseAnd();
      if (right === null) return null;
      left = { kind: 'binary', op: 'or', left, right };
    }
    return left;
  }

  private parseAnd(): ParsedExpr | null {
    let left = this.parseNot();
    if (left === null) return null;
    while (this.peek()?.kind === 'and') {
      this.pos += 1;
      const right = this.parseNot();
      if (right === null) return null;
      left = { kind: 'binary', op: 'and', left, right };
    }
    return left;
  }

  private parseNot(): ParsedExpr | null {
    if (!this.enter()) return null;
    try {
      if (this.peek()?.kind === 'not') {
        this.pos += 1;
        const operand = this.parseNot();
        if (operand === null) return null;
        return { kind: 'unary', op: 'not', operand };
      }
      return this.parseEquality();
    } finally {
      this.leave();
    }
  }

  private parseEquality(): ParsedExpr | null {
    let left = this.parseComparison();
    if (left === null) return null;
    while (true) {
      const kind = this.peek()?.kind;
      const op: ActiveBinaryOp | null =
        kind === 'equal' ? '==' : kind === 'not_equal' ? '!=' : null;
      if (op === null) break;
      this.pos += 1;
      const right = this.parseComparison();
      if (right === null) return null;
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseComparison(): ParsedExpr | null {
    let left = this.parseAdd();
    if (left === null) return null;
    while (true) {
      const kind = this.peek()?.kind;
      let op: ActiveBinaryOp | null = null;
      if (kind === 'less') op = '<';
      else if (kind === 'less_equal') op = '<=';
      else if (kind === 'greater') op = '>';
      else if (kind === 'greater_equal') op = '>=';
      if (op === null) break;
      this.pos += 1;
      const right = this.parseAdd();
      if (right === null) return null;
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseAdd(): ParsedExpr | null {
    let left = this.parseMul();
    if (left === null) return null;
    while (true) {
      const kind = this.peek()?.kind;
      const op: ActiveBinaryOp | null = kind === 'plus' ? '+' : kind === 'minus' ? '-' : null;
      if (op === null) break;
      this.pos += 1;
      const right = this.parseMul();
      if (right === null) return null;
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseMul(): ParsedExpr | null {
    let left = this.parseUnary();
    if (left === null) return null;
    while (true) {
      const kind = this.peek()?.kind;
      let op: ActiveBinaryOp | null = null;
      if (kind === 'star') op = '*';
      else if (kind === 'slash') op = '/';
      else if (kind === 'percent') op = '%';
      if (op === null) break;
      this.pos += 1;
      const right = this.parseUnary();
      if (right === null) return null;
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseUnary(): ParsedExpr | null {
    if (!this.enter()) return null;
    try {
      if (this.peek()?.kind === 'minus') {
        this.pos += 1;
        const operand = this.parseUnary();
        if (operand === null) return null;
        return { kind: 'unary', op: '-', operand };
      }
      return this.parsePrimary();
    } finally {
      this.leave();
    }
  }

  private parsePrimary(): ParsedExpr | null {
    const tok = this.peek();
    if (tok === undefined) return null;
    switch (tok.kind) {
      case 'number':
        this.pos += 1;
        return tok.isInteger && Number.isSafeInteger(tok.value)
          ? { kind: 'int', value: tok.value }
          : { kind: 'float', value: tok.value };
      case 'string':
        this.pos += 1;
        return { kind: 'string', value: tok.value };
      case 'bool':
        this.pos += 1;
        return { kind: 'bool', value: tok.value };
      case 'color':
        this.pos += 1;
        return { kind: 'color', value: tok.value };
      case 'na':
        this.pos += 1;
        return { kind: 'na' };
      case 'left_paren': {
        this.pos += 1;
        const inner = this.parseTernary();
        if (inner === null || this.peek()?.kind !== 'right_paren') return null;
        this.pos += 1;
        return inner;
      }
      case 'identifier':
      case 'type_keyword': {
        const parts: string[] = [tok.value];
        this.pos += 1;
        while (this.peek()?.kind === 'dot') {
          const member = tokenName(this.tokens[this.pos + 1]);
          if (member === null) return null;
          parts.push(member);
          this.pos += 2;
        }
        // A call `f(...)` or index `a[...]` is never a valid primary here.
        const after = this.peek()?.kind;
        if (after === 'left_paren' || after === 'left_bracket') return null;
        return { kind: 'name', parts };
      }
      default:
        return null;
    }
  }
}

function isNumeric(
  val: ConstValue,
): val is { readonly kind: 'int' | 'float'; readonly value: number } {
  return val.kind === 'int' || val.kind === 'float';
}

function evalParsed(
  expr: ParsedExpr,
  env: ReadonlyMap<string, ConstValue>,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
): ConstValue | null {
  switch (expr.kind) {
    case 'int':
    case 'float':
    case 'bool':
    case 'string':
    case 'color':
      return expr;
    case 'na':
      return null;
    case 'name':
      if (expr.parts.length === 1) {
        return env.get(expr.parts[0] ?? '') ?? null;
      }
      return resolveDottedConstant(expr.parts, enums);
    case 'unary': {
      const inner = evalParsed(expr.operand, env, enums);
      if (inner === null) return null;
      if (expr.op === '-') {
        if (inner.kind === 'int') {
          const neg = -inner.value;
          return Number.isSafeInteger(neg)
            ? { kind: 'int', value: neg }
            : { kind: 'float', value: neg };
        }
        if (inner.kind === 'float') return { kind: 'float', value: -inner.value };
        return null;
      }
      return inner.kind === 'bool' ? { kind: 'bool', value: !inner.value } : null;
    }
    case 'binary':
      return evalBinary(
        expr.op,
        evalParsed(expr.left, env, enums),
        evalParsed(expr.right, env, enums),
      );
    case 'ternary': {
      const test = evalParsed(expr.test, env, enums);
      if (test === null || test.kind !== 'bool') return null;
      return evalParsed(test.value ? expr.whenTrue : expr.whenFalse, env, enums);
    }
  }
}

function evalBinary(
  op: ActiveBinaryOp,
  left: ConstValue | null,
  right: ConstValue | null,
): ConstValue | null {
  if (left === null || right === null) return null;
  switch (op) {
    case '+':
      if (left.kind === 'string' && right.kind === 'string') {
        return { kind: 'string', value: left.value + right.value };
      }
      if (isNumeric(left) && isNumeric(right)) {
        const sum = left.value + right.value;
        if (!Number.isFinite(sum)) return null;
        return left.kind === 'int' && right.kind === 'int' && Number.isSafeInteger(sum)
          ? { kind: 'int', value: sum }
          : { kind: 'float', value: sum };
      }
      return null;
    case '-':
    case '*':
    case '/':
    case '%': {
      if (!isNumeric(left) || !isNumeric(right)) return null;
      if ((op === '/' || op === '%') && right.value === 0) return null;
      let res: number;
      if (op === '-') res = left.value - right.value;
      else if (op === '*') res = left.value * right.value;
      else if (op === '/') res = left.value / right.value;
      else res = left.value % right.value;
      if (!Number.isFinite(res)) return null;
      const keepInt =
        op !== '/' && left.kind === 'int' && right.kind === 'int' && Number.isSafeInteger(res);
      return keepInt ? { kind: 'int', value: res } : { kind: 'float', value: res };
    }
    case '==':
    case '!=': {
      const equal =
        isNumeric(left) && isNumeric(right)
          ? left.value === right.value
          : left.kind === right.kind
            ? left.value === right.value
            : null;
      if (equal === null) return null;
      return { kind: 'bool', value: op === '==' ? equal : !equal };
    }
    case '<':
    case '<=':
    case '>':
    case '>=': {
      if (!isNumeric(left) || !isNumeric(right)) return null;
      let cmp: boolean;
      if (op === '<') cmp = left.value < right.value;
      else if (op === '<=') cmp = left.value <= right.value;
      else if (op === '>') cmp = left.value > right.value;
      else cmp = left.value >= right.value;
      return { kind: 'bool', value: cmp };
    }
    case 'and':
      return left.kind === 'bool' && right.kind === 'bool'
        ? { kind: 'bool', value: left.value && right.value }
        : null;
    case 'or':
      return left.kind === 'bool' && right.kind === 'bool'
        ? { kind: 'bool', value: left.value || right.value }
        : null;
  }
}

/** Evaluates a constant expression (§4.a Grammar subset + §4.c evaluator). */
export function evalConstant(
  tokens: readonly Token[],
  env: ReadonlyMap<string, ConstValue>,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
): ConstValue | null {
  const parsed = new ExprParser(tokens).parse();
  if (parsed === null) return null;
  return evalParsed(parsed, env, enums);
}

function bindParsed(
  expr: ParsedExpr,
  env: ReadonlyMap<string, ConstValue>,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
  declaredInputs: ReadonlySet<string>,
): ActiveExpr | null {
  switch (expr.kind) {
    case 'int':
    case 'float':
    case 'bool':
    case 'string':
    case 'color':
      return { kind: 'literal', value: expr.value };
    case 'na':
      return null;
    case 'name': {
      if (expr.parts.length === 1) {
        const name = expr.parts[0] ?? '';
        if (declaredInputs.has(name)) {
          return { kind: 'input', id: name };
        }
        const constant = env.get(name);
        return constant !== undefined ? { kind: 'literal', value: constant.value } : null;
      }
      const constant = resolveDottedConstant(expr.parts, enums);
      return constant !== null ? { kind: 'literal', value: constant.value } : null;
    }
    case 'unary': {
      const operand = bindParsed(expr.operand, env, enums, declaredInputs);
      return operand !== null ? { kind: 'unary', op: expr.op, operand } : null;
    }
    case 'binary': {
      const left = bindParsed(expr.left, env, enums, declaredInputs);
      const right = bindParsed(expr.right, env, enums, declaredInputs);
      return left !== null && right !== null ? { kind: 'binary', op: expr.op, left, right } : null;
    }
    case 'ternary': {
      const test = bindParsed(expr.test, env, enums, declaredInputs);
      const thenBranch = bindParsed(expr.whenTrue, env, enums, declaredInputs);
      const elseBranch = bindParsed(expr.whenFalse, env, enums, declaredInputs);
      if (test === null || thenBranch === null || elseBranch === null) return null;
      return {
        kind: 'ternary',
        test,
        // biome-ignore lint/suspicious/noThenProperty: ActiveExpr spec (§4.a) names the ternary branch `then`.
        then: thenBranch,
        else: elseBranch,
      };
    }
  }
}

/** Parses and binds an input's `active` argument (§4.c). */
export function bindActiveExpr(
  tokens: readonly Token[],
  env: ReadonlyMap<string, ConstValue>,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
  declaredInputs: ReadonlySet<string>,
): ActiveExpr | 'unreadable' {
  const parsed = new ExprParser(tokens).parse();
  if (parsed === null) return 'unreadable';
  return bindParsed(parsed, env, enums, declaredInputs) ?? 'unreadable';
}

/** Names that are the target of `:=`, `+=`, `-=`, `*=`, `/=`, `%=` anywhere in the token stream. */
export function collectReassignedNames(tokens: readonly Token[]): Set<string> {
  const reassigned = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === undefined) continue;
    if (tok.kind === 'identifier') {
      const prev = i > 0 ? tokens[i - 1]?.kind : undefined;
      const next = tokens[i + 1]?.kind;
      if (prev !== 'dot' && next !== undefined && REASSIGN_KINDS.has(next)) {
        reassigned.add(tok.value);
      }
    } else if (tok.kind === 'left_bracket') {
      // Tuple reassignment: `[a, b] := expr`
      let depth = 1;
      let j = i + 1;
      while (j < tokens.length && depth > 0) {
        const t = tokens[j];
        if (t === undefined || t.kind === 'eof') break;
        if (t.kind === 'left_bracket' || t.kind === 'left_paren') depth += 1;
        else if (t.kind === 'right_bracket' || t.kind === 'right_paren') depth -= 1;
        j += 1;
      }
      if (depth === 0 && tokens[j]?.kind === 'reassign') {
        for (let k = i + 1; k < j - 1; k++) {
          const member = tokens[k];
          if (member?.kind === 'identifier' && tokens[k - 1]?.kind !== 'dot') {
            reassigned.add(member.value);
          }
        }
      }
    }
  }
  return reassigned;
}

/**
 * Builds the constant environment (§4.a): top-level `NAME = <constant>` or
 * `[qualifier] <type> NAME = <constant>` without `var`/`varip`, never reassigned, in source order.
 */
export function buildConstantEnvironment(
  statements: readonly Statement[],
  reassigned: ReadonlySet<string>,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
): Map<string, ConstValue> {
  const env = new Map<string, ConstValue>();
  for (const stmt of statements) {
    if (stmt.depth !== 0 || stmt.tokens.length < 3) continue;
    const first = stmt.tokens[0];
    if (first === undefined) continue;
    if (first.kind === 'var' || first.kind === 'varip') continue;
    if (first.kind === 'identifier' && RESERVED_DECL_WORDS.has(first.value)) continue;

    let pos = 0;
    const t0 = stmt.tokens[pos];
    if (
      t0?.kind === 'identifier' &&
      QUALIFIERS.has(t0.value) &&
      stmt.tokens[pos + 1]?.kind !== 'assign'
    ) {
      pos += 1;
    }
    const maybeType = stmt.tokens[pos];
    if (
      maybeType !== undefined &&
      (maybeType.kind === 'type_keyword' || maybeType.kind === 'identifier') &&
      stmt.tokens[pos + 1]?.kind !== 'assign'
    ) {
      pos += 1;
    }
    const nameTok = stmt.tokens[pos];
    if (nameTok?.kind !== 'identifier' || stmt.tokens[pos + 1]?.kind !== 'assign') continue;
    if (reassigned.has(nameTok.value)) continue;

    const valueTokens = stmt.tokens.slice(pos + 2);
    const evaluated = evalConstant(valueTokens, env, enums);
    if (evaluated !== null) {
      env.set(nameTok.value, evaluated);
    }
  }
  return env;
}
