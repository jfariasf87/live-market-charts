// `inputActivity` and the `active` check `compile` makes (`docs/pine-ts.md` §4.c): an input's
// `active` condition, bound by the scanner, evaluated against the values being edited.
import type { ActiveExpr, ScannedInput } from '@md/pine-lang/scan';
import type { StoredInput } from '@md/protocol/base';
import type { Diagnostic, InputValues } from '@md/protocol/pine';
import { type CompileOptions, compileSource } from './compile.ts';
import { ignoredActiveDiagnostic } from './diagnostics.ts';

/** A value a condition computes with: numbers (colours packed), strings (sources, enums), bools. */
type Value = number | string | boolean;

/** What an input reads when a condition names it: its value, or `undefined` for an unknown one. */
export type InputLookup = (id: string) => StoredInput | undefined;

function numeric(left: Value | undefined, right: Value | undefined): [number, number] | null {
  return typeof left === 'number' && typeof right === 'number' ? [left, right] : null;
}

/** Pine gives `na` where JavaScript gives a non-finite number (a division by zero). */
function finite(value: number): number | undefined {
  return Number.isFinite(value) ? value : undefined;
}

function binary(
  op: Extract<ActiveExpr, { kind: 'binary' }>['op'],
  left: Value | undefined,
  right: Value | undefined,
): Value | undefined {
  if (op === '+' && typeof left === 'string' && typeof right === 'string') return left + right;
  if (op === '==' || op === '!=') {
    if (left === undefined || typeof left !== typeof right) return undefined;
    return op === '==' ? left === right : left !== right;
  }
  if (op === 'and' || op === 'or') {
    if (typeof left !== 'boolean' || typeof right !== 'boolean') return undefined;
    return op === 'and' ? left && right : left || right;
  }
  const numbers = numeric(left, right);
  if (numbers === null) return undefined;
  const [a, b] = numbers;
  switch (op) {
    case '+':
      return finite(a + b);
    case '-':
      return finite(a - b);
    case '*':
      return finite(a * b);
    case '/':
      return finite(a / b);
    case '%':
      return finite(a % b);
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '>':
      return a > b;
    case '>=':
      return a >= b;
  }
}

/** §4.c "Evaluation": the condition's value, `undefined` when it is unknown. */
export function evaluateActive(expr: ActiveExpr, lookup: InputLookup): Value | undefined {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'input':
      return lookup(expr.id)?.value;
    case 'unary': {
      const operand = evaluateActive(expr.operand, lookup);
      if (expr.op === '-') return typeof operand === 'number' ? -operand : undefined;
      return typeof operand === 'boolean' ? !operand : undefined;
    }
    case 'binary':
      return binary(expr.op, evaluateActive(expr.left, lookup), evaluateActive(expr.right, lookup));
    case 'ternary': {
      const test = evaluateActive(expr.test, lookup);
      if (typeof test !== 'boolean') return undefined;
      return evaluateActive(test ? expr.then : expr.else, lookup);
    }
  }
}

/** Whether the user can change an input with this condition; an unknown result leaves it editable. */
export function holds(condition: ActiveExpr, lookup: InputLookup): boolean {
  const result = evaluateActive(condition, lookup);
  return typeof result === 'boolean' ? result : true;
}

/** What `compile` keeps of an input's `active` argument: the condition, or a warning, or neither. */
export interface ActiveCheck {
  readonly condition: ActiveExpr | null;
  readonly diagnostic: Diagnostic | null;
}

/**
 * §4.c "Checking it": a condition that cannot be read, or that is not a bool at the defaults
 * (`defaults` gives the inputs above this one), is dropped with PINE7001; the literal `true` is
 * dropped silently.
 */
export function checkActive(input: ScannedInput, defaults: InputLookup): ActiveCheck {
  const { active } = input;
  if (active === null) return { condition: null, diagnostic: null };
  if (active !== 'unreadable') {
    if (active.kind === 'literal' && active.value === true) {
      return { condition: null, diagnostic: null };
    }
    if (typeof evaluateActive(active, defaults) === 'boolean') {
      return { condition: active, diagnostic: null };
    }
  }
  return {
    condition: null,
    diagnostic: ignoredActiveDiagnostic(input.callee, input.activeRange ?? input.range),
  };
}

/**
 * §4.c: for every input `compile` lists, whether the user can change it while the inputs hold
 * `values` (a missing value is the input's default). A source that does not compile lists none.
 */
export async function inputActivity(
  source: string,
  values: InputValues,
  options: CompileOptions = {},
): Promise<Record<string, boolean>> {
  const compiled = await compileSource(source, options);
  const defaults = new Map(compiled.inputs.map((input) => [input.definition.id, input.definition]));
  const lookup: InputLookup = (id) =>
    Object.hasOwn(values, id) ? values[id] : defaults.get(id)?.defaultValue;
  return Object.fromEntries(
    compiled.inputs.map((input) => [
      input.definition.id,
      input.condition === null || holds(input.condition, lookup),
    ]),
  );
}
