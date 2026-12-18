/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AlertCallSite, Declaration } from '@md/protocol/pine';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { lex } from '../lexer/index.ts';
import { type OutputSiteKind, type ScanOptions, scan } from './index.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const PROTOCOL_FIXTURES = join(REPO_ROOT, 'packages/protocol/test/fixtures/pine');
const PINETS_FIXTURES = join(REPO_ROOT, 'packages/pine-bridge/test/fixtures/pinets');

const SCRIPT_FIXTURE_NAMES = [
  'boxes',
  'breakouts',
  'heatmap',
  'labels',
  'levels',
  'linefills',
  'lines',
  'logs-and-alerts',
  'polylines',
  'series-kinds',
  'strategy',
  'table',
  'timed',
] as const;

function readLf(path: string): string {
  return readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
}

function pinetsEntryKind(callsiteId: string, style: unknown): OutputSiteKind {
  if (callsiteId.startsWith('#')) {
    if (style === 'hline') return 'hline';
    if (style === 'fill') return 'fill';
    return 'plot';
  }
  if (callsiteId.startsWith('plotshape#') || callsiteId.startsWith('plotchar#')) return 'marker';
  if (callsiteId.startsWith('plotarrow#')) return 'arrow';
  if (callsiteId.startsWith('plotcandle#') || callsiteId.startsWith('plotbar#')) return 'candle';
  if (callsiteId.startsWith('bgcolor#')) return 'background';
  if (callsiteId.startsWith('barcolor#')) return 'bar_color';
  throw new Error(`unexpected PineTS callsiteId: ${callsiteId}`);
}

function stripPinetsId(site: AlertCallSite & { readonly pinetsId: string }): AlertCallSite {
  const { pinetsId: _, ...rest } = site;
  return rest;
}

describe('scan — Rule 1: version', () => {
  it('reads PineTS version line anywhere and handles blanks/case/missing', () => {
    expect(scan('//@version=6\nindicator("T")').pineVersion).toBe(6);
    expect(scan('  // @version = 5  \nindicator("T")').pineVersion).toBe(5);
    expect(scan('indicator("T")\n// @VERSION = 6\nplot(close)').pineVersion).toBe(6);
    expect(scan('indicator("T")\nplot(close)').pineVersion).toBeNull();
    expect(scan('//@version=6\n//@version=5\nindicator("T")').pineVersion).toBe(6);
    expect(scan('//@version=6\r\nindicator("T")').declaration.pineVersion).toBe(6);
  });
});

describe('scan — Grammar subset: statements, calls, function definitions, constant environment', () => {
  it('treats function definitions (f(x) => ...) as definitions, not calls', () => {
    const src = [
      '//@version=6',
      'indicator("Defs")',
      'f(x) => x + 1',
      'plot(x) => x * 2',
      'alert(msg) => msg',
      'ta.nosuch(x) => x',
      'hline(close)',
    ].join('\n');
    const knownMembers = new Map<string, ReadonlySet<string>>([['ta', new Set(['sma'])]]);
    const res = scan(src, { knownMembers });
    expect(res.diagnostics).toEqual([]);
    expect(res.alertSites).toEqual([]);
    expect(res.outputs).toHaveLength(1);
    expect(res.outputs[0]).toMatchObject({ id: 0, kind: 'hline', callee: 'hline', pinetsId: '#0' });
  });

  it('tracks constant environment in source order and excludes var/varip and reassigned names', () => {
    const src = [
      '//@version=6',
      'A = 2',
      'int B = A + 3',
      'const string TITLE = "Const" + " Title"',
      'var C = 4',
      'varip D = 5',
      'E = 6',
      'E := 7',
      'F = 8',
      'if true',
      '    F += 1',
      'G = 9',
      'G -= 1',
      'H = 10',
      'H *= 2',
      'I = 11',
      'I /= 2',
      'J = 12',
      'J %= 2',
      'LATER = UNDEF_YET + 1',
      'UNDEF_YET = 1',
      'indicator(TITLE, precision = B, max_bars_back = C, max_lines_count = D, max_labels_count = E, max_boxes_count = F, max_polylines_count = G)',
    ].join('\n');
    const res = scan(src);
    expect(res.diagnostics).toEqual([]);
    expect(res.declaration.title).toBe('Const Title');
    expect(res.declaration.precision).toBe(5);
    expect(res.declaration.maxBarsBack).toBeNull();
    expect(res.declaration.maxLinesCount).toBeNull();
    expect(res.declaration.maxLabelsCount).toBeNull();
    expect(res.declaration.maxBoxesCount).toBeNull();
    expect(res.declaration.maxPolylinesCount).toBeNull();

    // Verify H, I, J, LATER are also excluded from constEnv via declaration args.
    const res2 = scan(
      [
        '//@version=6',
        'H = 10',
        'H *= 2',
        'I = 11',
        'I /= 2',
        'J = 12',
        'J %= 2',
        'LATER = UNDEF + 1',
        'UNDEF = 1',
        'indicator("T", precision = H, max_bars_back = I, max_lines_count = J, max_labels_count = LATER)',
      ].join('\n'),
    );
    expect(res2.declaration.precision).toBeNull();
    expect(res2.declaration.maxBarsBack).toBeNull();
    expect(res2.declaration.maxLinesCount).toBeNull();
    expect(res2.declaration.maxLabelsCount).toBeNull();

    // Non-top-level bindings and tuple reassignments are not constants; `==` and `:=` are not named args.
    const res3 = scan(
      [
        '//@version=6',
        'K = 4',
        'L = 5',
        '[K, L] := [1, 2]',
        'if true',
        '    INNER = 3',
        'OV = not false',
        'CALC = (10 - 2) / 4 > 1 ? 6 % 4 : 9',
        'indicator("T", overlay = OV, precision = CALC, max_bars_back = K, max_lines_count = INNER)',
        'alertcondition(title == "x", "My Title", "My Msg")',
      ].join('\n'),
    );
    expect(res3.diagnostics).toEqual([]);
    expect(res3.declaration.overlay).toBe(true);
    expect(res3.declaration.precision).toBe(2);
    expect(res3.declaration.maxBarsBack).toBeNull();
    expect(res3.declaration.maxLinesCount).toBeNull();
    expect(res3.alertSites[0]).toMatchObject({ title: 'My Title', message: 'My Msg' });
  });

  it('handles continuation lines joined by the lexer and nested brackets in arguments', () => {
    const src = [
      '//@version=6',
      'indicator(',
      '    "Multi",',
      '    overlay = true,',
      '    precision = (1 + 2)',
      ')',
    ].join('\n');
    const res = scan(src);
    expect(res.diagnostics).toEqual([]);
    expect(res.declaration.title).toBe('Multi');
    expect(res.declaration.overlay).toBe(true);
    expect(res.declaration.precision).toBe(3);
  });
});

describe('scan — Rule 2: declaration', () => {
  it('emits PINE3001 at zero range when declaration is missing and returns default declaration', () => {
    const res = scan('//@version=6\nplot(close)');
    expect(res.diagnostics).toEqual([
      {
        code: 'PINE3001',
        severity: 'error',
        category: 'semantic',
        message:
          'A script must contain exactly one indicator(), strategy(), or library() declaration.',
        range: {
          start: { line: 1, column: 1, offset: 0 },
          end: { line: 1, column: 1, offset: 0 },
        },
      },
    ]);
    expect(res.declaration).toEqual({
      scriptType: 'indicator',
      pineVersion: 6,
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
    });
  });

  it('emits PINE3001 at the first callee when multiple declarations exist and still fills from first', () => {
    const src = '//@version=6\nindicator("First", overlay = true)\nstrategy("Second")';
    const res = scan(src);
    expect(res.diagnostics).toHaveLength(1);
    expect(res.diagnostics[0]).toMatchObject({
      code: 'PINE3001',
      severity: 'error',
      category: 'semantic',
      range: {
        start: { line: 2, column: 1, offset: 13 },
        end: { line: 2, column: 10, offset: 22 },
      },
    });
    expect(res.declaration.scriptType).toBe('indicator');
    expect(res.declaration.title).toBe('First');
    expect(res.declaration.overlay).toBe(true);
  });

  it('emits PINE3002 when title is missing, non-constant, or not the first argument', () => {
    const noTitle = scan('//@version=6\nindicator(overlay = true)');
    expect(noTitle.diagnostics).toHaveLength(1);
    expect(noTitle.diagnostics[0]).toMatchObject({
      code: 'PINE3002',
      severity: 'error',
      category: 'semantic',
      message: 'indicator() title must be a constant string.',
      range: {
        start: { line: 2, column: 1, offset: 13 },
        end: { line: 2, column: 10, offset: 22 },
      },
    });
    expect(noTitle.declaration.title).toBe('');
    expect(noTitle.declaration.overlay).toBe(true);

    const dynamicTitle = scan('//@version=6\nstrategy(syminfo.ticker)');
    expect(dynamicTitle.diagnostics).toHaveLength(1);
    expect(dynamicTitle.diagnostics[0]?.code).toBe('PINE3002');
    expect(dynamicTitle.diagnostics[0]?.message).toBe(
      'strategy() title must be a constant string.',
    );

    const namedFirst = scan('//@version=6\nlibrary(title = "Lib")');
    expect(namedFirst.diagnostics).toEqual([]);
    expect(namedFirst.declaration.scriptType).toBe('library');
    expect(namedFirst.declaration.title).toBe('Lib');
  });

  it('emits PINE9001 for unsupported named arguments and ignores positional args after title', () => {
    const src = '//@version=6\nindicator("T", "ShortPos", true, bogus = 1, initial_capital = 5000)';
    const res = scan(src);
    expect(res.declaration.title).toBe('T');
    expect(res.declaration.shortTitle).toBeNull();
    expect(res.declaration.overlay).toBe(false);
    expect(res.diagnostics).toHaveLength(2);
    expect(res.diagnostics[0]).toMatchObject({
      code: 'PINE9001',
      severity: 'error',
      category: 'unsupported',
      message: "Unsupported indicator() argument 'bogus'.",
    });
    expect(
      src.slice(res.diagnostics[0]?.range.start.offset, res.diagnostics[0]?.range.end.offset),
    ).toBe('bogus');
    expect(res.diagnostics[1]).toMatchObject({
      code: 'PINE9001',
      severity: 'error',
      category: 'unsupported',
      message: "Unsupported indicator() argument 'initial_capital'.",
    });
  });

  it('parses all common and strategy fields with exact type and range constraints', () => {
    const src = [
      '//@version=6',
      'strategy(',
      '  "Full",',
      '  shorttitle = "F",',
      '  overlay = true,',
      '  format = format.price,',
      '  precision = 4,',
      '  max_bars_back = 500,',
      '  max_lines_count = 10,',
      '  max_labels_count = 20,',
      '  max_boxes_count = 30,',
      '  max_polylines_count = 40,',
      '  behind_chart = true,',
      '  initial_capital = 25000.5,',
      '  default_qty_type = strategy.cash,',
      '  default_qty_value = 0,',
      '  commission_type = strategy.commission.cash_per_order,',
      '  commission_value = 1.25,',
      '  slippage = 2.9,',
      '  pyramiding = 3.7,',
      '  currency = currency.EUR,',
      '  process_orders_on_close = true,',
      '  calc_on_every_tick = true',
      ')',
    ].join('\n');
    const res = scan(src);
    expect(res.diagnostics).toEqual([]);
    expect(res.declaration).toEqual({
      scriptType: 'strategy',
      pineVersion: 6,
      title: 'Full',
      shortTitle: 'F',
      overlay: true,
      format: 'format.price',
      precision: 4,
      maxBarsBack: 500,
      maxLinesCount: 10,
      maxLabelsCount: 20,
      maxBoxesCount: 30,
      maxPolylinesCount: 40,
      behindChart: true,
      strategy: {
        initialCapital: 25000.5,
        quantityType: 'cash',
        quantityValue: 0,
        commissionType: 'cash_per_order',
        commissionValue: 1.25,
        slippage: 2,
        pyramiding: 3,
        currency: 'currency.EUR',
        processOrdersOnClose: true,
        calcOnEveryTick: true,
      },
    });

    // Reject out-of-range / wrong-type values (keep defaults).
    const bad = scan(
      [
        '//@version=6',
        'strategy("Bad", precision = 2.5, initial_capital = 0, default_qty_type = strategy.percent_of_equity, default_qty_value = -1, commission_type = strategy.commission.cash_per_contract, commission_value = -0.1, slippage = 1000000, pyramiding = -1)',
      ].join('\n'),
    );
    expect(bad.diagnostics).toEqual([]);
    expect(bad.declaration.precision).toBeNull();
    expect(bad.declaration.strategy).toMatchObject({
      initialCapital: 1_000_000,
      quantityType: 'percent_of_equity',
      quantityValue: 1,
      commissionType: 'cash_per_contract',
      commissionValue: 0,
      slippage: 0,
      pyramiding: 1,
    });

    // The upper bound holds for pyramiding as well as slippage.
    const huge = scan('//@version=6\nstrategy("Huge", pyramiding = 1000000)');
    expect(huge.declaration.strategy?.pyramiding).toBe(1);
  });

  it('takes a named first argument for the title only when it is named title', () => {
    const res = scan('//@version=6\nindicator(format = "price", title = "T")');
    expect(res.declaration.title).toBe('');
    expect(res.declaration.format).toBe('price');
    expect(res.diagnostics.map((d) => d.code)).toEqual(['PINE3002']);
  });

  it('reads only top-level declaration calls', () => {
    const res = scan('//@version=6\nif barstate.isfirst\n    indicator("Nested")\nplot(close)');
    expect(res.declaration.title).toBe('');
    expect(res.diagnostics.map((d) => d.code)).toEqual(['PINE3001']);
    expect(res.diagnostics[0]?.range.start.offset).toBe(0);
  });

  it('reads declaration even from broken source that fails to parse', () => {
    const res = scan('//@version=6\nindicator("Broken")\nplot(close');
    expect(res.diagnostics).toEqual([]);
    expect(res.declaration).toEqual({
      scriptType: 'indicator',
      pineVersion: 6,
      title: 'Broken',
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
    });
  });
});

describe('scan — Rule 3: enums', () => {
  it('reads top-level enum and export enum with titled and untitled members', () => {
    const src = [
      '//@version=6',
      'library("Enums")',
      'enum Side',
      '    long = "Long"',
      '    short',
      'export enum Mode',
      '    fast = "Fast"',
      '    slow = "Slow"',
      '    auto',
    ].join('\n');
    const res = scan(src);
    expect(res.diagnostics).toEqual([]);
    expect(res.enums.get('Side')).toEqual([
      { name: 'long', title: 'Long' },
      { name: 'short', title: 'short' },
    ]);
    expect(res.enums.get('Mode')).toEqual([
      { name: 'fast', title: 'Fast' },
      { name: 'slow', title: 'Slow' },
      { name: 'auto', title: 'auto' },
    ]);
  });
});

describe('scan — Rule 4: inputs and active binding (§4.c)', () => {
  it('keeps top-level and top-level if/else-chain inputs, rejects function/loop/switch/partial RHS', () => {
    const src = [
      '//@version=6',
      'indicator("Inputs")',
      'a = input.int(10)',
      'var simple int b = input.int(-5)',
      'varip float c = input.float(1.5)',
      'series d = input(2)',
      'if true',
      '    e = input.bool(true)',
      '    if false',
      '        f = input.price(100)',
      'else if true',
      '    g = input.string("x")',
      'else',
      '    h = input.color(color.red)',
      'fn(x) =>',
      '    inFn = input.int(1)',
      '    inFn + x',
      'for i = 0 to 2',
      '    inFor = input.int(1)',
      '    if true',
      '        inForIf = input.int(1)',
      'while false',
      '    inWhile = input.int(1)',
      'switch a',
      '    1 =>',
      '        inSwitch = input.int(1)',
      'inlineExpr = input.int(14) + 1',
      'wrapped = math.max(1, input.int(14))',
    ].join('\n');
    const res = scan(src);
    expect(res.inputs.map((i) => i.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    expect(res.inputs.map((i) => i.callee)).toEqual([
      'input.int',
      'input.int',
      'input.float',
      'input',
      'input.bool',
      'input.price',
      'input.string',
      'input.color',
    ]);
    expect(res.inputs.map((i) => i.defaultIsIntLiteral)).toEqual([
      true,
      true,
      false,
      true,
      false,
      true,
      false,
      false,
    ]);
  });

  it('reads enumDefault, enumOptions and binds active expressions with full precedence', () => {
    const src = [
      '//@version=6',
      'indicator("Active")',
      'enum Mode',
      '    fast = "Fast"',
      '    slow = "Slow"',
      '    mid = "Mid"',
      'LIMIT = 10',
      'flag = input.bool(true)',
      'n = input.int(5)',
      'tint = input.color(color.red)',
      'mode = input.enum(Mode.fast, "Mode", options = [Mode.fast, Mode.slow])',
      'cond1 = input.int(1, active = not flag or n + 2 * 3 >= LIMIT and mode == Mode.fast)',
      'cond2 = input.int(2, active = flag ? tint == color.red : -n != 0 ? true : false)',
      'cond3 = input.int(3, active = below)',
      'below = input.bool(true)',
      'badCall = input.int(4, active = ta.sma(close, 5) > 0)',
      'badIdx = input.int(5, active = close[1] > 0)',
      'badNa = input.int(6, active = na)',
      'badSelf = input.int(7, active = badSelf)',
      'badVar = input.int(8, active = barstate.islast)',
    ].join('\n');
    const res = scan(src);
    const byId = new Map(res.inputs.map((inp) => [inp.id, inp]));

    const mode = byId.get('mode');
    expect(mode?.enumDefault).toBe('Mode.fast');
    expect(mode?.enumOptions).toEqual(['Mode.fast', 'Mode.slow']);
    expect(mode?.active).toBeNull();
    expect(mode?.activeRange).toBeNull();

    // `not flag or (n + (2 * 3) >= 10) and (mode == "Mode.fast")`
    expect(byId.get('cond1')?.active).toEqual({
      kind: 'binary',
      op: 'or',
      left: { kind: 'unary', op: 'not', operand: { kind: 'input', id: 'flag' } },
      right: {
        kind: 'binary',
        op: 'and',
        left: {
          kind: 'binary',
          op: '>=',
          left: {
            kind: 'binary',
            op: '+',
            left: { kind: 'input', id: 'n' },
            right: {
              kind: 'binary',
              op: '*',
              left: { kind: 'literal', value: 2 },
              right: { kind: 'literal', value: 3 },
            },
          },
          right: { kind: 'literal', value: 10 },
        },
        right: {
          kind: 'binary',
          op: '==',
          left: { kind: 'input', id: 'mode' },
          right: { kind: 'literal', value: 'Mode.fast' },
        },
      },
    });
    const c1Range = byId.get('cond1')?.activeRange;
    expect(c1Range).not.toBeNull();
    expect(src.slice(c1Range?.start.offset, c1Range?.end.offset)).toBe(
      'active = not flag or n + 2 * 3 >= LIMIT and mode == Mode.fast',
    );

    // Right-associative ternary + color.red packed + unary minus
    expect(byId.get('cond2')?.active).toEqual({
      kind: 'ternary',
      test: { kind: 'input', id: 'flag' },
      // biome-ignore lint/suspicious/noThenProperty: ActiveExpr spec (§4.a) names the ternary branch `then`.
      then: {
        kind: 'binary',
        op: '==',
        left: { kind: 'input', id: 'tint' },
        right: { kind: 'literal', value: 0xf236_45ff },
      },
      else: {
        kind: 'ternary',
        test: {
          kind: 'binary',
          op: '!=',
          left: { kind: 'unary', op: '-', operand: { kind: 'input', id: 'n' } },
          right: { kind: 'literal', value: 0 },
        },
        // biome-ignore lint/suspicious/noThenProperty: ActiveExpr spec (§4.a) names the ternary branch `then`.
        then: { kind: 'literal', value: true },
        else: { kind: 'literal', value: false },
      },
    });

    // Input declared below, call, index, na, self, runtime var -> all 'unreadable'
    expect(byId.get('cond3')?.active).toBe('unreadable');
    expect(byId.get('badCall')?.active).toBe('unreadable');
    expect(byId.get('badIdx')?.active).toBe('unreadable');
    expect(byId.get('badNa')?.active).toBe('unreadable');
    expect(byId.get('badSelf')?.active).toBe('unreadable');
    expect(byId.get('badVar')?.active).toBe('unreadable');

    // Remaining binary operators (-, /, %, <, <=, >) and hex color literals in active expressions.
    const opsSrc = [
      '//@version=6',
      'indicator("Ops")',
      'x = input.int(1)',
      'c = input.color(#112233)',
      'check = input.int(2, active = (x - 1) / 2 % 3 < 4 and x <= 5 and x > 0 and c == #11223344)',
    ].join('\n');
    const opsRes = scan(opsSrc);
    const checkInput = opsRes.inputs.find((i) => i.id === 'check');
    expect(checkInput?.active).toEqual({
      kind: 'binary',
      op: 'and',
      left: {
        kind: 'binary',
        op: 'and',
        left: {
          kind: 'binary',
          op: 'and',
          left: {
            kind: 'binary',
            op: '<',
            left: {
              kind: 'binary',
              op: '%',
              left: {
                kind: 'binary',
                op: '/',
                left: {
                  kind: 'binary',
                  op: '-',
                  left: { kind: 'input', id: 'x' },
                  right: { kind: 'literal', value: 1 },
                },
                right: { kind: 'literal', value: 2 },
              },
              right: { kind: 'literal', value: 3 },
            },
            right: { kind: 'literal', value: 4 },
          },
          right: {
            kind: 'binary',
            op: '<=',
            left: { kind: 'input', id: 'x' },
            right: { kind: 'literal', value: 5 },
          },
        },
        right: {
          kind: 'binary',
          op: '>',
          left: { kind: 'input', id: 'x' },
          right: { kind: 'literal', value: 0 },
        },
      },
      right: {
        kind: 'binary',
        op: '==',
        left: { kind: 'input', id: 'c' },
        right: { kind: 'literal', value: 0x1122_3344 },
      },
    });
  });
});

describe('scan — Rule 5: alert sites and PINE5007', () => {
  it('parses alert() and alertcondition() frequencies, trimmed literals, pinetsIds, and flags nested alertcondition', () => {
    const src = [
      '//@version=6',
      'indicator("Alerts")',
      'alert("  hi  ")',
      'alert(freq = "alert.freq_all", message = "   ")',
      'alert("dyn", myFreq)',
      'alertcondition(close > open, "  Title  ", "  Body  ")',
      'if barstate.islast',
      '    alertcondition(true, message = "Nested")',
      '    other.alert("ignored")',
    ].join('\n');
    const res = scan(src);
    expect(res.alertSites).toHaveLength(5);
    expect(res.alertSites[0]).toMatchObject({
      frequency: 'once_per_bar',
      isCondition: false,
      title: null,
      message: 'hi',
      pinetsId: 'alert_0',
    });
    expect(res.alertSites[1]).toMatchObject({
      frequency: 'all',
      isCondition: false,
      title: null,
      message: null,
      pinetsId: 'alert_1',
    });
    expect(res.alertSites[2]).toMatchObject({
      frequency: null,
      isCondition: false,
      title: null,
      message: 'dyn',
      pinetsId: 'alert_2',
    });
    expect(res.alertSites[3]).toMatchObject({
      frequency: 'all',
      isCondition: true,
      title: 'Title',
      message: 'Body',
      pinetsId: 'alertcondition_0',
    });
    expect(res.alertSites[4]).toMatchObject({
      frequency: 'all',
      isCondition: true,
      title: null,
      message: 'Nested',
      pinetsId: 'alertcondition_1',
    });

    expect(res.diagnostics).toHaveLength(1);
    expect(res.diagnostics[0]).toMatchObject({
      code: 'PINE5007',
      severity: 'error',
      category: 'semantic',
      message: "alertcondition() can only be called in the script's global scope.",
      range: res.alertSites[4]?.range,
    });
  });
});

describe('scan — Rule 6: outputs', () => {
  it('orders outputs by closing parenthesis: fill(plot(open), plot(high)) gives #0, #1, #2', () => {
    const res = scan('//@version=6\nindicator("T")\nfill(plot(open), plot(high))');
    expect(
      res.outputs.map(({ id, kind, callee, pinetsId }) => ({ id, kind, callee, pinetsId })),
    ).toEqual([
      { id: 0, kind: 'plot', callee: 'plot', pinetsId: '#0' },
      { id: 1, kind: 'plot', callee: 'plot', pinetsId: '#1' },
      { id: 2, kind: 'fill', callee: 'fill', pinetsId: '#2' },
    ]);
  });

  it('numbers strategy.exit among plot/hline/fill and then drops it', () => {
    const src = [
      '//@version=6',
      'strategy("S")',
      'plot(open)',
      'strategy.exit("E", "L")',
      'hline(100)',
      'fill(plot(high), plot(low))',
    ].join('\n');
    const res = scan(src);
    expect(
      res.outputs.map(({ id, kind, callee, pinetsId }) => ({ id, kind, callee, pinetsId })),
    ).toEqual([
      { id: 0, kind: 'plot', callee: 'plot', pinetsId: '#0' },
      { id: 1, kind: 'hline', callee: 'hline', pinetsId: '#2' },
      { id: 2, kind: 'plot', callee: 'plot', pinetsId: '#3' },
      { id: 3, kind: 'plot', callee: 'plot', pinetsId: '#4' },
      { id: 4, kind: 'fill', callee: 'fill', pinetsId: '#5' },
    ]);
  });

  it('does not treat dotted calls like ta.sma( or foo.plot( as outputs', () => {
    const src = [
      '//@version=6',
      'indicator("T")',
      'x = ta.sma(close, 10)',
      'foo.plot(x)',
      'plotshape(true)',
      'plotshape(false)',
      'plotchar(true)',
      'plotarrow(1)',
      'plotcandle(open, high, low, close)',
      'plotbar(open, high, low, close)',
      'bgcolor(color.red)',
      'barcolor(color.blue)',
    ].join('\n');
    const res = scan(src);
    expect(
      res.outputs.map(({ id, kind, callee, pinetsId }) => ({ id, kind, callee, pinetsId })),
    ).toEqual([
      { id: 0, kind: 'marker', callee: 'plotshape', pinetsId: 'plotshape#0' },
      { id: 1, kind: 'marker', callee: 'plotshape', pinetsId: 'plotshape#1' },
      { id: 2, kind: 'marker', callee: 'plotchar', pinetsId: 'plotchar#0' },
      { id: 3, kind: 'arrow', callee: 'plotarrow', pinetsId: 'plotarrow#0' },
      { id: 4, kind: 'candle', callee: 'plotcandle', pinetsId: 'plotcandle#0' },
      { id: 5, kind: 'candle', callee: 'plotbar', pinetsId: 'plotbar#0' },
      { id: 6, kind: 'background', callee: 'bgcolor', pinetsId: 'bgcolor#0' },
      { id: 7, kind: 'bar_color', callee: 'barcolor', pinetsId: 'barcolor#0' },
    ]);
  });
});

describe('scan — Rule 7: unknown builtins', () => {
  const knownMembers: ReadonlyMap<string, ReadonlySet<string>> = new Map([
    ['ta', new Set(['sma', 'ema'])],
    ['color', new Set(['new', 'rgb'])],
    ['input', new Set(['int'])],
  ]);

  it('skips rule 7 when knownMembers is omitted and reports PINE5006 when provided', () => {
    const src = [
      '//@version=6',
      'indicator("T")',
      'x = input.int(10)',
      'a = ta.sma(close, x)',
      'b = ta.nosuch(close, x)',
      'c = color.badfn(color.red)',
      'd = syminfo.nosuch()',
      'e = chart.point.from_index(bar_index, close)',
    ].join('\n');

    expect(scan(src).diagnostics).toEqual([]);

    const withCheck = scan(src, { knownMembers });
    expect(withCheck.diagnostics).toHaveLength(2);
    expect(withCheck.diagnostics[0]).toMatchObject({
      code: 'PINE5006',
      severity: 'error',
      category: 'semantic',
      message: 'ta.nosuch is not a function PineTS runs.',
    });
    expect(
      src.slice(
        withCheck.diagnostics[0]?.range.start.offset,
        withCheck.diagnostics[0]?.range.end.offset,
      ),
    ).toBe('ta.nosuch');
    expect(withCheck.diagnostics[1]).toMatchObject({
      code: 'PINE5006',
      severity: 'error',
      category: 'semantic',
      message: 'color.badfn is not a function PineTS runs.',
    });
  });

  it('skips namespace check when script declares a variable, function, type, enum or import alias of that name', () => {
    const varShadows = scan('//@version=6\nindicator("T")\nta = 1\nplot(ta.nosuch(close))', {
      knownMembers,
    });
    expect(varShadows.diagnostics).toEqual([]);

    const fnShadows = scan('//@version=6\nindicator("T")\nmath(x) => x\nplot(math.nosuch(1))', {
      knownMembers,
    });
    expect(fnShadows.diagnostics).toEqual([]);

    const typeShadows = scan(
      '//@version=6\nindicator("T")\ntype str\n    int a\nplot(str.nosuch())',
      {
        knownMembers,
      },
    );
    expect(typeShadows.diagnostics).toEqual([]);

    const enumShadows = scan('//@version=6\nindicator("T")\nenum box\n    a\nplot(box.nosuch())', {
      knownMembers,
    });
    expect(enumShadows.diagnostics).toEqual([]);

    const importShadows = scan(
      '//@version=6\nindicator("T")\nimport me/Tools/1 as ta\nplot(ta.nosuch(close))',
      { knownMembers },
    );
    expect(importShadows.diagnostics).toEqual([]);

    const defaultImportShadows = scan(
      '//@version=6\nindicator("T")\nimport me/ta/1\nplot(ta.nosuch(close))',
      { knownMembers },
    );
    expect(defaultImportShadows.diagnostics).toEqual([]);
  });
});

describe('scan — Rule 8: intrabars and visible range', () => {
  it('detects request.security_lower_tf, request.footprint, and chart visible bar time reads', () => {
    expect(scan('//@version=6\nindicator("T")\nplot(close)')).toMatchObject({
      usesIntrabars: false,
      readsVisibleRange: false,
    });
    expect(
      scan(
        '//@version=6\nindicator("T")\nx = request.security_lower_tf(syminfo.tickerid, "1", close)',
      ),
    ).toMatchObject({ usesIntrabars: true, readsVisibleRange: false });
    expect(scan('//@version=6\nindicator("T")\nx = request.footprint(10, 70)')).toMatchObject({
      usesIntrabars: true,
      readsVisibleRange: false,
    });
    expect(scan('//@version=6\nindicator("T")\nx = chart.left_visible_bar_time')).toMatchObject({
      usesIntrabars: false,
      readsVisibleRange: true,
    });
    expect(scan('//@version=6\nindicator("T")\nx = chart.right_visible_bar_time')).toMatchObject({
      usesIntrabars: false,
      readsVisibleRange: true,
    });
    // Strings, comments, and other prefixes do not trigger flags.
    expect(
      scan(
        '//@version=6\nindicator("T")\n// request.footprint() chart.left_visible_bar_time\ns = "request.security_lower_tf() chart.right_visible_bar_time"\nx = other.chart.left_visible_bar_time',
      ),
    ).toMatchObject({ usesIntrabars: false, readsVisibleRange: false });
  });
});

describe('scan — fixtures', () => {
  it('reproduces both compiles in api/program.json', () => {
    const program = JSON.parse(readLf(join(PROTOCOL_FIXTURES, 'api/program.json'))) as {
      calls: {
        op: string;
        request: { source?: string };
        response: {
          declaration?: Declaration;
          inputs?: { id: string; hasActiveCondition: boolean }[];
          alertSites?: AlertCallSite[];
        };
      }[];
    };
    const compiles = program.calls.filter((c) => c.op === 'compile');
    expect(compiles).toHaveLength(2);

    // First compile: full strategy script
    const first = compiles[0];
    if (first === undefined || first.request.source === undefined)
      throw new Error('missing compile 0');
    const r1 = scan(first.request.source);
    expect(r1.diagnostics).toEqual([]);
    expect(r1.declaration).toEqual(first.response.declaration);
    expect(r1.inputs.map((i) => i.id)).toEqual(first.response.inputs?.map((i) => i.id));
    expect(r1.inputs.map((i) => i.active !== null)).toEqual(
      first.response.inputs?.map((i) => i.hasActiveCondition),
    );
    expect(r1.enums.get('Mode')).toEqual([
      { name: 'fast', title: 'Fast' },
      { name: 'slow', title: 'Slow' },
    ]);
    const modeInput = r1.inputs.find((i) => i.id === 'mode');
    expect(modeInput?.enumDefault).toBe('Mode.fast');
    const levelInput = r1.inputs.find((i) => i.id === 'level');
    expect(levelInput?.defaultIsIntLiteral).toBe(true);
    const extraInput = r1.inputs.find((i) => i.id === 'extra');
    expect(extraInput?.active).toEqual({ kind: 'input', id: 'on' });
    expect(r1.alertSites.map(stripPinetsId)).toEqual(first.response.alertSites);
    expect(r1.alertSites.map((s) => s.pinetsId)).toEqual(['alertcondition_0', 'alert_0']);

    // Second compile: Broken source
    const second = compiles[1];
    if (second === undefined || second.request.source === undefined)
      throw new Error('missing compile 1');
    const r2 = scan(second.request.source);
    expect(r2.declaration).toEqual(second.response.declaration);
  });

  it('reproduces instance_create declaration in api/session.json', () => {
    const session = JSON.parse(readLf(join(PROTOCOL_FIXTURES, 'api/session.json'))) as {
      calls: {
        op: string;
        request: { source?: string };
        response: { declaration?: Declaration };
      }[];
    };
    const create = session.calls.find((c) => c.op === 'instance_create');
    if (create === undefined || create.request.source === undefined) {
      throw new Error('missing instance_create');
    }
    const res = scan(create.request.source);
    expect(res.diagnostics).toEqual([]);
    expect(res.declaration).toEqual(create.response.declaration);
  });

  // The 20 other runs are of DegenView's bundled indicators, which originals have replaced, so only
  // the fixture scripts still have the source their run was recorded from.
  it('reproduces alertCallSites of the 13 fixture scripts runs/*.json recorded', () => {
    for (const name of SCRIPT_FIXTURE_NAMES) {
      const run = JSON.parse(readLf(join(PROTOCOL_FIXTURES, 'runs', `${name}.json`))) as {
        alertCallSites: AlertCallSite[];
      };
      const res = scan(readLf(join(PROTOCOL_FIXTURES, 'scripts', `${name}.pine`)));
      expect(res.alertSites.map(stripPinetsId), `alertCallSites for ${name}`).toEqual(
        run.alertCallSites,
      );
      if (name === 'logs-and-alerts') {
        expect(res.alertSites.map((s) => s.pinetsId)).toEqual([
          'alertcondition_0',
          'alert_0',
          'alert_1',
          'alert_2',
        ]);
      }
    }
  });

  it.each(SCRIPT_FIXTURE_NAMES)(
    'matches PineTS _callsiteId and output kind for scripts/%s.pine',
    (name) => {
      const source = readLf(join(PROTOCOL_FIXTURES, 'scripts', `${name}.pine`));
      const dump = JSON.parse(readLf(join(PINETS_FIXTURES, `${name}.json`))) as {
        final: {
          plots: Record<string, { _callsiteId?: string; options?: { style?: unknown } }>;
        };
      };
      const expected = Object.entries(dump.final.plots)
        .filter(([key]) => !key.startsWith('__'))
        .map(([, entry]) => {
          const pinetsId = entry._callsiteId;
          if (typeof pinetsId !== 'string') {
            throw new Error(`missing _callsiteId in ${name}.json`);
          }
          return {
            pinetsId,
            kind: pinetsEntryKind(pinetsId, entry.options?.style),
          };
        });

      const res = scan(source);
      expect(res.outputs.map(({ pinetsId, kind }) => ({ pinetsId, kind }))).toEqual(expected);
      res.outputs.forEach((out, idx) => {
        expect(out.id).toBe(idx);
      });
    },
  );

  it('matches the worked example of series-kinds.pine row by row', () => {
    const source = readLf(join(PROTOCOL_FIXTURES, 'scripts/series-kinds.pine'));
    const res = scan(source);
    expect(
      res.outputs.map(({ id, kind, callee, pinetsId, range }) => ({
        id,
        kind,
        callee,
        pinetsId,
        line: range.start.line,
      })),
    ).toEqual([
      { id: 0, kind: 'plot', callee: 'plot', pinetsId: '#0', line: 7 },
      { id: 1, kind: 'plot', callee: 'plot', pinetsId: '#1', line: 11 },
      { id: 2, kind: 'plot', callee: 'plot', pinetsId: '#2', line: 12 },
      { id: 3, kind: 'fill', callee: 'fill', pinetsId: '#3', line: 13 },
      { id: 4, kind: 'background', callee: 'bgcolor', pinetsId: 'bgcolor#0', line: 15 },
      { id: 5, kind: 'bar_color', callee: 'barcolor', pinetsId: 'barcolor#0', line: 16 },
      { id: 6, kind: 'arrow', callee: 'plotarrow', pinetsId: 'plotarrow#0', line: 17 },
      { id: 7, kind: 'marker', callee: 'plotchar', pinetsId: 'plotchar#0', line: 18 },
      { id: 8, kind: 'candle', callee: 'plotcandle', pinetsId: 'plotcandle#0', line: 19 },
      { id: 9, kind: 'candle', callee: 'plotbar', pinetsId: 'plotbar#0', line: 20 },
      { id: 10, kind: 'hline', callee: 'hline', pinetsId: '#4', line: 21 },
    ]);
  });
});

describe('scan — properties (fast-check)', () => {
  const fixtureSources = SCRIPT_FIXTURE_NAMES.map((name) =>
    readLf(join(PROTOCOL_FIXTURES, 'scripts', `${name}.pine`)),
  );
  const sampleKnownMembers: ScanOptions = {
    knownMembers: new Map([
      ['ta', new Set(['sma', 'ema', 'rsi', 'atr', 'change', 'crossover', 'crossunder'])],
      ['math', new Set(['max', 'min', 'abs', 'floor'])],
      ['str', new Set(['tostring'])],
      ['color', new Set(['new', 'rgb'])],
    ]),
  };

  it('never throws on arbitrary strings and keeps outputs[i].id === i', () => {
    fc.assert(
      fc.property(fc.string(), fc.boolean(), (source, useKnown) => {
        const res = scan(source, useKnown ? sampleKnownMembers : undefined);
        for (let i = 0; i < res.outputs.length; i++) {
          expect(res.outputs[i]?.id).toBe(i);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('never throws on fixture sources with random tokens deleted and keeps outputs[i].id === i', () => {
    const fixtureTokenSpans = fixtureSources.map((source) => {
      const spans = lex(source)
        .tokens.filter((t) => t.range.start.offset < t.range.end.offset)
        .map((t) => [t.range.start.offset, t.range.end.offset] as const);
      return { source, spans };
    });

    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: fixtureTokenSpans.length - 1 }),
        fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 1, maxLength: 25 }),
        (scriptIdx, rawIndices) => {
          const entry = fixtureTokenSpans[scriptIdx];
          if (entry === undefined || entry.spans.length === 0) return;
          const deleteSet = new Set(rawIndices.map((n) => n % entry.spans.length));
          const sorted = [...deleteSet]
            .map((idx) => entry.spans[idx])
            .filter((s): s is readonly [number, number] => s !== undefined)
            .sort((a, b) => a[0] - b[0]);

          let mutated = '';
          let cursor = 0;
          for (const [start, end] of sorted) {
            if (start < cursor) continue;
            mutated += entry.source.slice(cursor, start);
            cursor = end;
          }
          mutated += entry.source.slice(cursor);

          const res = scan(mutated, sampleKnownMembers);
          for (let i = 0; i < res.outputs.length; i++) {
            expect(res.outputs[i]?.id).toBe(i);
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});
