import type { ActiveExpr } from '@md/pine-lang/scan';
import type { StoredInput } from '@md/protocol/base';
import { CompileResult, InputValues, MAX_SOURCE_LENGTH } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { evaluateActive, holds, type InputLookup, inputActivity } from './activity.ts';
import { compile } from './compile.ts';
import { activityExchange } from './test/compile/pinets.ts';

const HEAD = '//@version=6\nindicator("T")\n';

const lit = (value: number | string | boolean): ActiveExpr => ({ kind: 'literal', value });
const ref = (id: string): ActiveExpr => ({ kind: 'input', id });
const bin = (
  op: Extract<ActiveExpr, { kind: 'binary' }>['op'],
  left: ActiveExpr,
  right: ActiveExpr,
): ActiveExpr => ({ kind: 'binary', op, left, right });

/** A lookup over fixed values, as `inputActivity` hands one to the evaluator. */
function lookupOf(values: Record<string, StoredInput>): InputLookup {
  return (id) => values[id];
}

const NONE: InputLookup = () => undefined;

async function activity(body: string, values: Record<string, StoredInput> = {}) {
  return inputActivity(`${HEAD}${body}\nplot(close)`, InputValues.parse(values));
}

describe('inputActivity: the worked example (program.json)', () => {
  it('{on: false} → {on: true, fast: false}', async () => {
    const exchange = activityExchange();
    const values = InputValues.parse(exchange.values);
    expect(values).toEqual({ on: { kind: 'bool', value: false } });
    expect(await inputActivity(exchange.source, values)).toEqual({ on: true, fast: false });
    expect(exchange.active).toEqual({ on: true, fast: false });
  });

  it('a missing value is the default: {} → {on: true, fast: true}', async () => {
    const exchange = activityExchange();
    expect(await inputActivity(exchange.source, {})).toEqual({ on: true, fast: true });
  });
});

describe('evaluateActive: operators and kinds (§4.c "Evaluation")', () => {
  it('arithmetic on numbers', () => {
    expect(evaluateActive(bin('+', lit(2), lit(3)), NONE)).toBe(5);
    expect(evaluateActive(bin('-', lit(2), lit(3)), NONE)).toBe(-1);
    expect(evaluateActive(bin('*', lit(2), lit(3)), NONE)).toBe(6);
    expect(evaluateActive(bin('/', lit(3), lit(2)), NONE)).toBe(1.5);
    expect(evaluateActive(bin('%', lit(7), lit(3)), NONE)).toBe(1);
    expect(evaluateActive({ kind: 'unary', op: '-', operand: lit(4) }, NONE)).toBe(-4);
  });

  it('a division by zero is na, so unknown', () => {
    expect(evaluateActive(bin('/', lit(1), lit(0)), NONE)).toBeUndefined();
    expect(evaluateActive(bin('%', lit(1), lit(0)), NONE)).toBeUndefined();
  });

  it('+ joins two strings; on a string and a number it is unknown', () => {
    expect(evaluateActive(bin('+', lit('ab'), lit('cd')), NONE)).toBe('abcd');
    expect(evaluateActive(bin('+', lit('ab'), lit(1)), NONE)).toBeUndefined();
    expect(evaluateActive(bin('+', lit(1), lit('ab')), NONE)).toBeUndefined();
    expect(evaluateActive(bin('-', lit('ab'), lit('a')), NONE)).toBeUndefined();
  });

  it('== and != on equal kinds; on two kinds unknown', () => {
    expect(evaluateActive(bin('==', lit(2), lit(2)), NONE)).toBe(true);
    expect(evaluateActive(bin('==', lit('a'), lit('b')), NONE)).toBe(false);
    expect(evaluateActive(bin('!=', lit('a'), lit('b')), NONE)).toBe(true);
    expect(evaluateActive(bin('!=', lit(true), lit(true)), NONE)).toBe(false);
    expect(evaluateActive(bin('==', lit(1), lit('1')), NONE)).toBeUndefined();
    expect(evaluateActive(bin('!=', lit(true), lit(1)), NONE)).toBeUndefined();
    expect(evaluateActive(bin('==', ref('gone'), ref('gone')), NONE)).toBeUndefined();
  });

  it('comparisons on numbers only', () => {
    expect(evaluateActive(bin('<', lit(1), lit(2)), NONE)).toBe(true);
    expect(evaluateActive(bin('<', lit(2), lit(2)), NONE)).toBe(false);
    expect(evaluateActive(bin('<=', lit(2), lit(2)), NONE)).toBe(true);
    expect(evaluateActive(bin('<=', lit(3), lit(2)), NONE)).toBe(false);
    expect(evaluateActive(bin('>', lit(3), lit(2)), NONE)).toBe(true);
    expect(evaluateActive(bin('>', lit(2), lit(2)), NONE)).toBe(false);
    expect(evaluateActive(bin('>=', lit(2), lit(2)), NONE)).toBe(true);
    expect(evaluateActive(bin('>=', lit(1), lit(2)), NONE)).toBe(false);
    expect(evaluateActive(bin('<', lit('a'), lit('b')), NONE)).toBeUndefined();
  });

  it('and, or, not on bools only', () => {
    expect(evaluateActive(bin('and', lit(true), lit(false)), NONE)).toBe(false);
    expect(evaluateActive(bin('and', lit(true), lit(true)), NONE)).toBe(true);
    expect(evaluateActive(bin('or', lit(false), lit(true)), NONE)).toBe(true);
    expect(evaluateActive(bin('or', lit(false), lit(false)), NONE)).toBe(false);
    expect(evaluateActive(bin('and', lit(true), lit(1)), NONE)).toBeUndefined();
    expect(evaluateActive(bin('or', lit(1), lit(true)), NONE)).toBeUndefined();
    expect(evaluateActive({ kind: 'unary', op: 'not', operand: lit(false) }, NONE)).toBe(true);
    expect(evaluateActive({ kind: 'unary', op: 'not', operand: lit(0) }, NONE)).toBeUndefined();
    expect(evaluateActive({ kind: 'unary', op: '-', operand: lit(true) }, NONE)).toBeUndefined();
  });

  it('?: on a bool test takes one branch; any other test is unknown', () => {
    const ternary = (test: ActiveExpr): ActiveExpr => ({
      kind: 'ternary',
      test,
      // biome-ignore lint/suspicious/noThenProperty: ActiveExpr names the ternary branch `then`.
      then: lit('yes'),
      else: lit('no'),
    });
    expect(evaluateActive(ternary(lit(true)), NONE)).toBe('yes');
    expect(evaluateActive(ternary(lit(false)), NONE)).toBe('no');
    expect(evaluateActive(ternary(lit(1)), NONE)).toBeUndefined();
  });

  it('inputs read their stored value: numbers, bools, strings, sources, packed colours', () => {
    const lookup = lookupOf({
      n: { kind: 'int', value: 3 },
      f: { kind: 'float', value: 1.5 },
      b: { kind: 'bool', value: true },
      s: { kind: 'string', value: 'Mode.fast' },
      src: { kind: 'source', value: 'close' },
      c: { kind: 'color', value: 0xff0000ff },
    });
    expect(evaluateActive(ref('n'), lookup)).toBe(3);
    expect(evaluateActive(ref('f'), lookup)).toBe(1.5);
    expect(evaluateActive(ref('b'), lookup)).toBe(true);
    expect(evaluateActive(bin('==', ref('s'), lit('Mode.fast')), lookup)).toBe(true);
    expect(evaluateActive(bin('==', ref('src'), lit('close')), lookup)).toBe(true);
    expect(evaluateActive(bin('==', ref('c'), lit(0xff0000ff)), lookup)).toBe(true);
    expect(evaluateActive(ref('missing'), lookup)).toBeUndefined();
  });

  it('holds: a bool result as it is, anything else (unknown) true', () => {
    expect(holds(lit(false), NONE)).toBe(false);
    expect(holds(lit(true), NONE)).toBe(true);
    expect(holds(lit(1), NONE)).toBe(true);
    expect(holds(ref('missing'), NONE)).toBe(true);
  });
});

describe('inputActivity on scripts: every kind through the scanner and PineTS', () => {
  it('numbers: arithmetic and comparison over an int input', async () => {
    const body = 'len = input.int(14)\nhalf = input.int(1, active = len / 2 > 5)';
    expect(await activity(body)).toEqual({ len: true, half: true });
    expect(await activity(body, { len: { kind: 'int', value: 10 } })).toEqual({
      len: true,
      half: false,
    });
  });

  it('enums: an Enum.member value against a dotted name', async () => {
    const body =
      'enum Mode\n    fast = "Fast"\n    slow = "Slow"\nmode = input.enum(Mode.fast)\nlen = input.int(3, active = mode == Mode.slow)';
    expect(await activity(body)).toEqual({ mode: true, len: false });
    expect(await activity(body, { mode: { kind: 'string', value: 'Mode.slow' } })).toEqual({
      mode: true,
      len: true,
    });
  });

  it('strings joined, sources by name, colours packed, constants folded', async () => {
    const body = [
      'PREFIX = "Cu"',
      's = input.string("Custom")',
      'a = input.int(1, active = PREFIX + "stom" == s)',
      'src = input.source(close)',
      'b = input.int(2, active = src == "close")',
      'c = input.color(color.red)',
      'd = input.int(3, active = c != #F23645)',
    ].join('\n');
    expect(await activity(body)).toEqual({
      s: true,
      a: true,
      src: true,
      b: true,
      c: true,
      d: false,
    });
    expect(
      await activity(body, {
        s: { kind: 'string', value: 'Other' },
        src: { kind: 'source', value: 'open' },
        c: { kind: 'color', value: 0x00ff00ff },
      }),
    ).toEqual({ s: true, a: false, src: true, b: false, c: true, d: true });
  });

  it('a value of another kind makes the condition unknown, so the input stays editable', async () => {
    const body = 'on = input.bool(true)\nfast = input.int(9, active = on)';
    expect(await activity(body, { on: { kind: 'int', value: 0 } })).toEqual({
      on: true,
      fast: true,
    });
  });

  it('a value whose id is an Object.prototype name is not read from the prototype', async () => {
    const body = 'toString = input.bool(false)\nfast = input.int(9, active = toString)';
    expect(await activity(body)).toEqual({ toString: true, fast: false });
  });

  it('active = false keeps the input inactive; active = true is dropped', async () => {
    expect(
      await activity('a = input.int(1, active = false)\nb = input.int(2, active = true)'),
    ).toEqual({ a: false, b: true });
  });
});

describe('compile: the active check (§4.c "Checking it")', () => {
  async function compiled(body: string) {
    return CompileResult.parse(await compile(`${HEAD}${body}\nplot(close)`));
  }

  const MESSAGE =
    'input.int(): `active` is ignored. Only inputs declared above it and constants can set it, so the input can always be edited.';

  it('an unreadable condition (a series) is PINE7001 at the active argument', async () => {
    const result = await compiled('a = input.int(1, active = close > 0)');
    expect(result.diagnostics).toEqual([
      {
        code: 'PINE7001',
        severity: 'warning',
        category: 'unsupported',
        message: MESSAGE,
        range: {
          start: { line: 3, column: 18, offset: 45 },
          end: { line: 3, column: 36, offset: 63 },
        },
      },
    ]);
    expect(result.inputs[0]?.hasActiveCondition).toBe(false);
  });

  it('an input declared below, or a call, is unreadable too', async () => {
    const below = await compiled('a = input.int(1, active = b)\nb = input.bool(true)');
    expect(below.diagnostics.map((d) => d.code)).toEqual(['PINE7001']);
    const call = await compiled('on = input.bool(true)\na = input.int(1, active = not na(on))');
    expect(call.diagnostics.map((d) => d.code)).toEqual(['PINE7001']);
  });

  it('a condition that is not a bool at the defaults is PINE7001', async () => {
    const number = await compiled('len = input.int(3)\na = input.int(1, active = len)');
    expect(number.diagnostics).toEqual([
      {
        code: 'PINE7001',
        severity: 'warning',
        category: 'unsupported',
        message: MESSAGE,
        range: {
          start: { line: 4, column: 18, offset: 64 },
          end: { line: 4, column: 30, offset: 76 },
        },
      },
    ]);
    const mixed = await compiled('s = input.string("x")\na = input.int(1, active = s == 1)');
    expect(mixed.diagnostics.map((d) => d.code)).toEqual(['PINE7001']);
    expect(mixed.inputs.map((i) => i.hasActiveCondition)).toEqual([false, false]);
  });

  it('a condition on an input left out has no default, so it is PINE7001', async () => {
    const result = await compiled(
      'LEN = 3\nLEN := 4\na = input.int(LEN)\nb = input.int(1, active = a > 2)',
    );
    expect(result.inputs.map((i) => i.id)).toEqual(['b']);
    expect(result.diagnostics.map((d) => d.code)).toEqual(['PINE7001']);
  });

  it('the callee is named in the message', async () => {
    const result = await compiled('x = input.float(1.5, active = close > 0)');
    expect(result.diagnostics[0]?.message).toBe(
      'input.float(): `active` is ignored. Only inputs declared above it and constants can set it, so the input can always be edited.',
    );
  });

  it('the literal true is dropped without a warning, a folded constant true too', async () => {
    const result = await compiled(
      'SHOW = true\na = input.int(1, active = true)\nb = input.int(2, active = SHOW)',
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inputs.map((i) => i.hasActiveCondition)).toEqual([false, false]);
  });

  it('a bool condition at the defaults is kept, even when false', async () => {
    const result = await compiled('on = input.bool(false)\na = input.int(1, active = on)');
    expect(result.diagnostics).toEqual([]);
    expect(result.inputs.map((i) => i.hasActiveCondition)).toEqual([false, true]);
  });

  it('inputActivity gives a dropped condition true', async () => {
    expect(await activity('a = input.int(1, active = close > 0)')).toEqual({ a: true });
  });
});

describe('inputActivity of a source that does not compile is {}', () => {
  const inputs = 'on = input.bool(true)\nfast = input.int(9, active = on)\nplot(fast)';

  it('§4.b.1: no version line, or an unsupported version', async () => {
    expect(await inputActivity(`indicator("T")\n${inputs}`, {})).toEqual({});
    expect(await inputActivity(`//@version=4\nindicator("T")\n${inputs}`, {})).toEqual({});
  });

  it('§4.b.2: too long, or nested too deep', async () => {
    const long = `${HEAD}${inputs}\n//${'x'.repeat(MAX_SOURCE_LENGTH)}`;
    expect(await inputActivity(long, {})).toEqual({});
    const deep = `${HEAD}${inputs}\nx = ${'('.repeat(300)}1${')'.repeat(300)}`;
    expect(await inputActivity(deep, {})).toEqual({});
  });

  it('§4.b.3 and §4.b.4: a lexer error, a scanner error', async () => {
    expect(await inputActivity(`${HEAD}${inputs}\nx = "open`, {})).toEqual({});
    expect(await inputActivity(`${HEAD}${inputs}\nplot(ta.nosuch(close))`, {})).toEqual({});
  });

  it('§4.b.5: a PineTS error lists no inputs either', async () => {
    expect(await inputActivity(`${HEAD}${inputs}\nplot(foo)`, {})).toEqual({});
  });

  it('the same source compiling gives every input', async () => {
    expect(await inputActivity(`${HEAD}${inputs}`, {})).toEqual({ on: true, fast: true });
  });
});
