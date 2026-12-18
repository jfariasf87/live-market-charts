import { describe, expect, it } from 'vitest';
import {
  BuiltinCatalog,
  CompileResult,
  Declaration,
  Diagnostic,
  INPUT_CONTROLS,
  INPUT_KINDS,
  InputDefinition,
  type SourceRange,
} from './index.ts';

function at(line: number, column: number, offset: number, length: number): SourceRange {
  return {
    start: { line, column, offset },
    end: { line, column: column + length, offset: offset + length },
  };
}

function input(
  id: string,
  fields: Partial<InputDefinition> & Pick<InputDefinition, 'kind' | 'defaultValue'>,
): InputDefinition {
  return {
    id,
    control: 'standard',
    title: null,
    tooltip: null,
    group: null,
    inline: null,
    confirm: false,
    minValue: null,
    maxValue: null,
    step: null,
    options: null,
    optionTitles: null,
    hasActiveCondition: false,
    ...fields,
  };
}

// One input per `input.*` function, as `compiler::collect_inputs` describes each.
const inputs: InputDefinition[] = [
  input('length', {
    kind: 'int',
    defaultValue: { kind: 'int', value: 14 },
    title: 'Length',
    minValue: 1,
    maxValue: 500,
    step: 1,
    group: 'Main',
    inline: 'a',
  }),
  input('mult', { kind: 'float', defaultValue: { kind: 'float', value: 2.5 }, step: 0.1 }),
  // `input.float(defval = 2)`: the constant is an int.
  input('factor', { kind: 'float', defaultValue: { kind: 'int', value: 2 } }),
  input('level', { kind: 'float', control: 'price', defaultValue: { kind: 'float', value: 100 } }),
  input('showBands', {
    kind: 'bool',
    defaultValue: { kind: 'bool', value: true },
    confirm: true,
    tooltip: 'Draw the bands',
  }),
  input('bandWidth', {
    kind: 'float',
    defaultValue: { kind: 'float', value: 1 },
    hasActiveCondition: true,
  }),
  input('maType', {
    kind: 'string',
    defaultValue: { kind: 'string', value: 'EMA' },
    options: [
      { kind: 'string', value: 'SMA' },
      { kind: 'string', value: 'EMA' },
    ],
  }),
  input('tint', { kind: 'color', defaultValue: { kind: 'color', value: 0x2196f3ff } }),
  input('start', { kind: 'time', defaultValue: { kind: 'int', value: 1_700_000_000_000 } }),
  input('src', { kind: 'string', defaultValue: { kind: 'source', value: 'close' } }),
  // `input(close)`: a series default makes the generic input a float.
  input('legacy', { kind: 'float', defaultValue: { kind: 'source', value: 'hl2' } }),
  input('side', {
    kind: 'string',
    defaultValue: { kind: 'string', value: 'Side.long' },
    options: [
      { kind: 'string', value: 'Side.long' },
      { kind: 'string', value: 'Side.short' },
    ],
    optionTitles: ['Long', 'Short'],
  }),
  input('other', {
    kind: 'string',
    control: 'symbol',
    defaultValue: { kind: 'string', value: 'BINANCE:ETHUSDT' },
  }),
  input('htf', {
    kind: 'string',
    control: 'timeframe',
    defaultValue: { kind: 'string', value: '60' },
    options: [
      { kind: 'string', value: '60' },
      { kind: 'string', value: 'D' },
    ],
  }),
  input('hours', {
    kind: 'string',
    control: 'session',
    defaultValue: { kind: 'string', value: '0930-1600' },
  }),
  input('notes', {
    kind: 'string',
    control: 'text_area',
    defaultValue: { kind: 'string', value: 'line one\nline two' },
  }),
];

const declaration: Declaration = {
  scriptType: 'indicator',
  pineVersion: 6,
  title: 'Bands',
  shortTitle: 'B',
  overlay: true,
  format: 'format.price',
  precision: 2,
  maxBarsBack: null,
  maxLinesCount: 100,
  maxLabelsCount: null,
  maxBoxesCount: null,
  maxPolylinesCount: null,
  behindChart: true,
  strategy: null,
};

const result: CompileResult = {
  diagnostics: [
    {
      code: 'PINE3053',
      severity: 'error',
      category: 'semantic',
      message: "Unknown function 'ta.smaa'. Did you mean 'ta.sma'?",
      range: at(9, 5, 180, 7),
    },
    {
      code: 'PINE7001',
      severity: 'warning',
      category: 'unsupported',
      message: 'input.float(): `active` is ignored.',
      range: at(4, 40, 61, 6),
    },
    {
      code: 'CE10190',
      severity: 'error',
      category: 'semantic',
      message: "'hl2' is a builtin variable read above its declaration.",
      range: at(12, 1, 240, 3),
    },
  ],
  declaration,
  inputs,
  alertSites: [
    {
      frequency: 'once_per_bar_close',
      isCondition: false,
      range: at(20, 5, 400, 40),
      title: null,
      message: 'Crossed',
    },
    { frequency: null, isCondition: false, range: at(21, 5, 445, 30), title: null, message: null },
    {
      frequency: 'all',
      isCondition: true,
      range: at(22, 1, 480, 50),
      title: 'Cross up',
      message: '{{ticker}} crossed at {{close}}',
    },
  ],
};

describe('CompileResult', () => {
  it('round-trips errors, warnings, inputs of every kind and alert calls', () => {
    expect(CompileResult.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
    expect(new Set(inputs.map((one) => one.kind))).toEqual(new Set(INPUT_KINDS));
    expect(new Set(inputs.map((one) => one.control))).toEqual(new Set(INPUT_CONTROLS));
  });

  it('carries a strategy declaration with its settings', () => {
    const strategy: Declaration = {
      ...declaration,
      scriptType: 'strategy',
      behindChart: null,
      strategy: {
        initialCapital: 10_000,
        quantityType: 'percent_of_equity',
        quantityValue: 10,
        commissionType: 'cash_per_contract',
        commissionValue: 0.5,
        slippage: 2,
        pyramiding: 3,
        currency: 'currency.EUR',
        processOrdersOnClose: true,
        calcOnEveryTick: true,
      },
    };
    expect(Declaration.parse(strategy)).toEqual(strategy);
    const broke = { ...strategy, strategy: { ...strategy.strategy, initialCapital: 0 } };
    expect(Declaration.safeParse(broke).success).toBe(false);
  });

  it('refuses option titles that do not match the options', () => {
    const [enumInput] = inputs.filter((one) => one.id === 'side');
    const short = { ...enumInput, optionTitles: ['Long'] };
    expect(InputDefinition.safeParse(short).success).toBe(false);
    const orphan = { ...enumInput, options: null };
    expect(InputDefinition.safeParse(orphan).success).toBe(false);
  });

  it('refuses unknown input kinds, controls and stored value kinds', () => {
    const [length] = inputs;
    expect(InputDefinition.safeParse({ ...length, kind: 'source' }).success).toBe(false);
    expect(InputDefinition.safeParse({ ...length, control: 'textarea' }).success).toBe(false);
    const enumKind = { ...length, defaultValue: { kind: 'enum', value: 'Side.long' } };
    expect(InputDefinition.safeParse(enumKind).success).toBe(false);
  });

  it('refuses diagnostics with an unknown severity, category or code', () => {
    const [first] = result.diagnostics;
    expect(Diagnostic.safeParse({ ...first, severity: 'info' }).success).toBe(false);
    expect(Diagnostic.safeParse({ ...first, category: 'type' }).success).toBe(false);
    expect(Diagnostic.safeParse({ ...first, code: 'pine3053' }).success).toBe(false);
    const before = { ...first, range: at(1, 1, -1, 0) };
    expect(Diagnostic.safeParse(before).success).toBe(false);
  });
});

describe('BuiltinCatalog', () => {
  it('round-trips names for completion', () => {
    const catalog: BuiltinCatalog = {
      functions: ['plot', 'ta.ema', 'ta.sma'],
      variables: ['bar_index', 'close'],
      constants: ['color.red', 'shape.circle'],
      types: ['chart.point', 'float', 'line'],
      namespaces: [{ name: 'ta', members: ['ema', 'sma'] }],
    };
    expect(BuiltinCatalog.parse(JSON.parse(JSON.stringify(catalog)))).toEqual(catalog);
    const blank = { ...catalog, namespaces: [{ name: 'ta', members: [''] }] };
    expect(BuiltinCatalog.safeParse(blank).success).toBe(false);
  });
});
