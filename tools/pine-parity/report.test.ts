import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import type { LabelOutput } from '@md/protocol/pine';
import { expect, describe as group, it } from 'vitest';
import type { CompileRecord, EngineRecord, Finding, OutputKey, StepRecord } from './compare.ts';
import {
  describe,
  formatValue,
  KNOWN_DIFFERENCES,
  parityReport,
  renderMarkdown,
  type ScriptReport,
  scriptReport,
  type TagContext,
  tagsOf,
  worstFirst,
} from './report.ts';

const BLUE_DV = 0x2196f3ff;
const BLUE_TV = 0x2962ffff;

function record(parts: Partial<EngineRecord> = {}): EngineRecord {
  return {
    compile: { kind: 'compiled', ok: true, codes: [] },
    outcome: { kind: 'ran' },
    steps: [],
    compileMs: 1,
    runMs: 2,
    ...parts,
  };
}

function context(source = '', a = record(), b = record()): TagContext {
  return { source, a, b };
}

const PLOT: OutputKey = { kind: 'plot', title: 'P', ordinal: 0 };
const ALL = { step: 'history', steps: ['history', 'tick 1'] } as const;
const LIVE = { step: 'tick 1', steps: ['tick 1', 'close'] } as const;

function channel(a: number | null, b: number | null, parts: Partial<Finding> = {}): Finding {
  return {
    area: 'series',
    output: PLOT,
    problem: 'channel',
    channel: 'values',
    compared: 'tolerance',
    outside: 1,
    worst: {
      bar: 4,
      a,
      b,
      abs: a === null || b === null ? null : Math.abs(a - b),
      rel: a === null || b === null || b === 0 ? null : Math.abs(a - b) / Math.abs(b),
    },
    ...ALL,
    ...parts,
  } as Finding;
}

function colorChannel(a: number, b: number, output: OutputKey = PLOT): Finding {
  return {
    area: 'series',
    output,
    problem: 'channel',
    channel: 'colors',
    compared: 'exact',
    outside: 3,
    worst: { bar: 0, a, b, abs: null, rel: null },
    ...ALL,
  };
}

function drawingField(
  field: string,
  a: unknown,
  b: unknown,
  parts: { kind?: 'label' | 'box' | 'table'; timeAnchored?: boolean } = {},
): Finding {
  return {
    area: 'drawing',
    kind: parts.kind ?? 'label',
    problem: 'field',
    field,
    pairs: 2,
    index: 0,
    a: a as number,
    b: b as number,
    timeAnchored: parts.timeAnchored ?? false,
    ...ALL,
  };
}

const compiled = (ok: boolean, codes: string[] = []): CompileRecord => ({
  kind: 'compiled',
  ok,
  codes,
});

function compileFinding(a: CompileRecord, b: CompileRecord, problem: 'outcome' | 'codes'): Finding {
  return { area: 'compile', problem, a, b, step: null, steps: [] };
}

const erroredStep: StepRecord = {
  step: 'history',
  result: {
    kind: 'output',
    error: { code: 'PINE5004', message: 'x' },
    rebuilt: true,
    inSync: true,
  },
  output: null,
  alerts: [],
};

group('KNOWN_DIFFERENCES', () => {
  it('names rows of §5, once each', () => {
    const names = KNOWN_DIFFERENCES.map((row) => row.name);
    expect(new Set(names).size).toBe(names.length);
  });

  const cases: [string, Finding, TagContext, string[]][] = [
    [
      'a renamed palette colour',
      colorChannel(0x000000ff, 0x363a45ff),
      context(),
      ['Named colours'],
    ],
    [
      'the same pair the other way',
      colorChannel(0x089981ff, 0x00897bff),
      context(),
      ['Named colours'],
    ],
    ['a colour of no pair', colorChannel(0x000000ff, 0x2962ffff), context(), []],
    [
      'the default plot blue',
      colorChannel(BLUE_DV, BLUE_TV),
      context(),
      ['Named colours', 'Default plot colour'],
    ],
    [
      'the blue pair outside a plot',
      colorChannel(BLUE_DV, BLUE_TV, { kind: 'fill', title: null, ordinal: 0 }),
      context(),
      ['Named colours'],
    ],
    ['an alpha off by 1', colorChannel(0x11223380, 0x1122337f), context(), ['color.new alpha']],
    [
      'an alpha off by 2',
      drawingField('cells[1].backgroundColor', 0x11223380, 0x1122337e, { kind: 'table' }),
      context(),
      ['color.new alpha'],
    ],
    ['an alpha off by 3', colorChannel(0x11223380, 0x1122337d), context(), []],
    ['another colour, same alpha', colorChannel(0x11223380, 0x11223480), context(), []],
    [
      'a value rounded to 10 decimals',
      channel(107.00060566709075, 107.0006056671),
      context(),
      ['Number precision'],
    ],
    ['a gap of 1e-6 at 1', channel(1 + 1e-6, 1), context(), ['Number precision']],
    ['a gap of 2e-6 at 1', channel(1 + 2e-6, 1), context(), []],
    ['a gap of 1e-6 near zero', channel(1e-6, 0), context(), ['Number precision']],
    ['a gap of 2e-4 at 100', channel(100.0002, 100), context(), []],
    ['na on one side', channel(null, 1), context(), []],
    ['a small gap in a colour', colorChannel(0x11223344, 0x11223345 + 0x100), context(), []],
    ['a close drawing position', drawingField('y', 50, 50 + 1e-7), context(), ['Number precision']],
    [
      'a close trade price',
      {
        area: 'strategy',
        problem: 'field',
        list: 'trades',
        field: 'entryPrice',
        pairs: 1,
        index: 0,
        a: 100,
        b: 100 + 1e-5,
        ...ALL,
      },
      context(),
      ['Number precision'],
    ],
    [
      'a v5 script refused',
      compileFinding(compiled(false, ['PINE0002']), compiled(true), 'outcome'),
      context('', record({ compile: compiled(false, ['PINE0002']) })),
      ['Pine versions'],
    ],
    [
      'a v5 script run on one side only',
      {
        area: 'outcome',
        a: { kind: 'invalid', code: 'PINE0002' },
        b: { kind: 'ran' },
        step: null,
        steps: [],
      },
      context('', record(), record({ compile: compiled(false, ['PINE0002']) })),
      ['Pine versions'],
    ],
    [
      'different codes',
      compileFinding(compiled(true, ['PINE7001']), compiled(true), 'codes'),
      context('', record({ compile: compiled(true, ['PINE7001']) })),
      ['Compile errors'],
    ],
    [
      'a compile that threw',
      compileFinding({ kind: 'threw', message: 'x' }, compiled(true), 'outcome'),
      context('', record({ compile: { kind: 'threw', message: 'x' } })),
      [],
    ],
    [
      'an error found at compile time against one at run time',
      compileFinding(compiled(false, ['PINE2001']), compiled(true), 'outcome'),
      context(
        '',
        record({ compile: compiled(false, ['PINE2001']) }),
        record({ steps: [erroredStep] }),
      ),
      ['Compile errors', 'Unknown builtins'],
    ],
    [
      'the same the other way round',
      compileFinding(compiled(true), compiled(false, ['PINE2001']), 'outcome'),
      context(
        '',
        record({ steps: [erroredStep] }),
        record({ compile: compiled(false, ['PINE2001']) }),
      ),
      ['Compile errors', 'Unknown builtins'],
    ],
    [
      'a compile error on one side and a clean run on the other',
      compileFinding(compiled(false, ['PINE2001']), compiled(true), 'outcome'),
      context('', record({ compile: compiled(false, ['PINE2001']) })),
      ['Compile errors'],
    ],
    [
      'display from another call',
      { area: 'series', output: PLOT, problem: 'field', field: 'display', a: 15, b: 1, ...ALL },
      context(),
      ['Options per bar'],
    ],
    [
      'histBase from another call',
      { area: 'series', output: PLOT, problem: 'field', field: 'histBase', a: 0, b: 1, ...ALL },
      context(),
      ['Options per bar'],
    ],
    [
      'a plot style',
      {
        area: 'series',
        output: PLOT,
        problem: 'field',
        field: 'style',
        a: 'line',
        b: 'area',
        ...ALL,
      },
      context(),
      [],
    ],
    [
      'a plot with show_last',
      channel(1, null),
      context('plot(close, show_last = 5)'),
      ['plot(show_last)'],
    ],
    ['a plot without show_last', channel(1, null), context('plot(close)'), []],
    [
      'plotchar text',
      {
        ...colorChannel(0, 0, { kind: 'marker', title: 'M', ordinal: 0 }),
        channel: 'texts',
        worst: { bar: 1, a: 'a', b: 'b', abs: null, rel: null },
      } as Finding,
      context('plotchar(c, text = str.tostring(bar_index))'),
      ['plotchar(text) per bar'],
    ],
    [
      'plotshape text',
      {
        ...colorChannel(0, 0, { kind: 'marker', title: 'M', ordinal: 0 }),
        channel: 'texts',
        worst: { bar: 1, a: 'a', b: 'b', abs: null, rel: null },
      } as Finding,
      context('plotshape(c, text = "x")'),
      [],
    ],
    [
      'a box text size',
      drawingField('textSize', 'normal', 'auto', { kind: 'box' }),
      context(),
      ['Box text size'],
    ],
    [
      'a box text size the other way',
      drawingField('textSize', 'auto', 'normal', { kind: 'box' }),
      context(),
      ['Box text size'],
    ],
    [
      'another box text size',
      drawingField('textSize', 'normal', 'small', { kind: 'box' }),
      context(),
      [],
    ],
    ['a label text size', drawingField('textSize', 'normal', 'auto'), context(), []],
    [
      'a percent-of-equity profit',
      {
        area: 'strategy',
        problem: 'field',
        list: 'trades',
        field: 'profit',
        pairs: 3,
        index: 0,
        a: 41,
        b: 40,
        ...ALL,
      },
      context('strategy("S", default_qty_type = strategy.percent_of_equity)'),
      ['Strategy quantities'],
    ],
    [
      'a fixed-quantity profit',
      {
        area: 'strategy',
        problem: 'field',
        list: 'trades',
        field: 'profit',
        pairs: 3,
        index: 0,
        a: 41,
        b: 40,
        ...ALL,
      },
      context('strategy("S")'),
      [],
    ],
    [
      'a security script over the history',
      channel(1, 2),
      context('x = request.security("BINANCE:ETHUSDT", "D", close)'),
      ['request.security symbols'],
    ],
    [
      'a security script on live steps only',
      channel(1, 2, LIVE),
      context('x = request.security("BINANCE:ETHUSDT", "D", close)'),
      ['Higher-timeframe values on the realtime bar'],
    ],
    [
      'a renko security',
      channel(1, 2),
      context(
        't = ticker.renko(syminfo.tickerid, "ATR", 10)\nx = request.security(t, "60", close)',
      ),
      [
        'request.security symbols',
        'ticker.renko() and the other constructions in request.security',
      ],
    ],
    [
      'a lower-timeframe request alone',
      channel(1, 2),
      context('x = request.security_lower_tf(syminfo.tickerid, "1", close)'),
      [],
    ],
    [
      'a month in seconds',
      channel(1, 2),
      context('s = timeframe.in_seconds("M")'),
      ['timeframe.in_seconds() of a month'],
    ],
    [
      'an alertcondition count on ticks',
      { area: 'alert', problem: 'count', a: 3, b: 1, ...LIVE },
      context('alertcondition(c, "Up")'),
      ['alertcondition on ticks'],
    ],
    [
      'an alert count with no alertcondition',
      { area: 'alert', problem: 'count', a: 3, b: 1, ...LIVE },
      context('alert("x")'),
      [],
    ],
    ['a varip script on live steps', channel(1, 2, LIVE), context('varip int n = 0'), ['varip']],
    ['a varip script over the history', channel(1, 2), context('varip int n = 0'), []],
    [
      'a time-anchored drawing',
      drawingField('x', 3, 9, { timeAnchored: true }),
      context(),
      ['Time-anchored drawings'],
    ],
    ['a drawing at bar time', drawingField('x', 3, 9), context(), []],
    [
      'a run difference',
      { area: 'run', problem: 'rebuilt', a: true, b: false, ...ALL },
      context('varip x = request.security("A", "D", close) ticker.renko( timeframe.in_seconds('),
      [],
    ],
  ];

  it.each(cases)('tags %s', (_name, finding, ctx, tags) => {
    expect(tagsOf(finding, ctx)).toEqual(tags);
  });

  it('takes the table it is given', () => {
    const rows = [{ name: 'Everything', matches: () => true }];
    expect(tagsOf(channel(1, 2), context(), rows)).toEqual(['Everything']);
  });
});

function label(id: number, text: string): LabelOutput {
  return {
    id,
    x: 1,
    y: 1,
    text,
    color: null,
    textColor: 0xffffffff,
    style: 'label_down',
    size: 'normal',
    tooltip: null,
    textAlign: 'center',
    yloc: 'price',
    timeAnchored: false,
    forceOverlay: false,
  };
}

function snapshot(parts: Partial<DecodedOutputSnapshot>): DecodedOutputSnapshot {
  return {
    overlay: true,
    barCount: 1,
    behindChart: false,
    plots: [],
    hlines: [],
    markers: [],
    arrows: [],
    backgrounds: [],
    barColors: [],
    fills: [],
    candles: [],
    lines: [],
    labels: [],
    boxes: [],
    linefills: [],
    polylines: [],
    tables: [],
    strategy: null,
    ...parts,
  };
}

function step(name: StepRecord['step'], output: DecodedOutputSnapshot, alerts = 0): StepRecord {
  return {
    step: name,
    result: { kind: 'output', error: null, rebuilt: name === 'history', inSync: true },
    output,
    alerts: Array.from({ length: alerts }, (_, id) => ({
      id,
      site: 0,
      bar: 1,
      time: 0,
      message: 'm',
      frequency: 'all' as const,
      isRealtime: true,
      isConfirmed: false,
    })),
  };
}

const SCRIPT = { name: 'demo', group: 'scripts', source: '' };

group('scriptReport', () => {
  it('sums up each side and tags the findings', () => {
    const a = record({
      steps: [
        step('history', snapshot({ labels: [label(0, 'a')] }), 1),
        step('tick 1', snapshot({ labels: [label(0, 'a'), label(1, 'b')] }), 2),
      ],
    });
    const b = record({
      steps: [
        step('history', snapshot({ labels: [label(4, 'a')] }), 1),
        step('tick 1', snapshot({ labels: [label(4, 'a'), label(5, 'B')] }), 2),
      ],
    });
    const report = scriptReport(SCRIPT, a, b);
    expect(report.a).toMatchObject({ drawings: 2, alerts: 3, trades: null, trouble: null });
    expect(report.findings).toMatchObject([{ area: 'drawing', field: 'text', tags: [] }]);
    expect(
      scriptReport(SCRIPT, a, b, [{ name: 'Known', matches: () => true }]).findings,
    ).toMatchObject([{ tags: ['Known'] }]);
  });

  it('counts the trades of the last step, and names the first trouble', () => {
    const strategy = {
      settings: {
        initialCapital: 1,
        quantityType: 'fixed' as const,
        quantityValue: 1,
        commissionType: 'percent' as const,
        commissionValue: 0,
        slippage: 0,
        pyramiding: 1,
        currency: null,
        processOrdersOnClose: false,
        calcOnEveryTick: false,
      },
      trades: [],
      openTrades: [],
      equity: new Float64Array(),
      openProfit: 0,
      chart: 'standard' as const,
    };
    const side = scriptReport(
      SCRIPT,
      record({
        steps: [
          step('history', snapshot({ strategy })),
          {
            ...step('tick 1', snapshot({ strategy })),
            result: { kind: 'failed', code: 'deadline', message: '' },
          },
          {
            ...step('tick 2', snapshot({ strategy })),
            result: {
              kind: 'output',
              error: { code: 'PINE4001', message: '' },
              rebuilt: false,
              inSync: true,
            },
          },
        ],
      }),
      record(),
    ).a;
    expect(side).toMatchObject({ trades: 0, trouble: 'deadline at tick 1' });
    const errored = scriptReport(SCRIPT, record({ steps: [erroredStep] }), record()).a;
    expect(errored.trouble).toBe('error PINE5004 at history');
  });
});

function scriptWith(
  name: string,
  findings: (Finding & { tags: string[] })[],
  parts: Partial<ScriptReport> = {},
): ScriptReport {
  const side = {
    compile: compiled(true),
    outcome: { kind: 'ran' } as const,
    trouble: null,
    compileMs: 3,
    runMs: 12.4,
    drawings: 0,
    alerts: 0,
    trades: null,
  };
  return {
    name,
    group: 'pine',
    a: side,
    b: side,
    series: { outputs: 2, same: 2, worstRel: null },
    findings,
    ...parts,
  };
}

const tagged = (finding: Finding, tags: string[] = []) => ({ ...finding, tags });

group('worstFirst', () => {
  it('puts a different outcome first, then unexplained findings, then all, then by name', () => {
    const outcome = tagged(compileFinding(compiled(false, ['PINE1']), compiled(true), 'outcome'), [
      'Known',
    ]);
    const plain = tagged(channel(1, 2));
    const known = tagged(channel(1, 2), ['Known']);
    const order = worstFirst([
      scriptWith('same', []),
      scriptWith('one known', [known]),
      scriptWith('two known', [known, known]),
      scriptWith('b one plain', [plain]),
      scriptWith('a one plain', [plain]),
      scriptWith('broken', [outcome]),
      scriptWith('outcome', [
        tagged(
          {
            area: 'outcome',
            a: { kind: 'ran' },
            b: { kind: 'invalid', code: 'X' },
            step: null,
            steps: [],
          },
          ['Known'],
        ),
      ]),
    ]).map((script) => script.name);
    expect(order).toEqual([
      'broken',
      'outcome',
      'a one plain',
      'b one plain',
      'two known',
      'one known',
    ]);
  });

  it('orders scripts of one name by group', () => {
    const plain = tagged(channel(1, 2));
    const order = worstFirst([
      scriptWith('x', [plain], { group: 'z' }),
      scriptWith('x', [plain], { group: 'a' }),
    ]).map((script) => script.group);
    expect(order).toEqual(['a', 'z']);
  });
});

group('parityReport', () => {
  it('counts the same, the differing and the unexplained scripts', () => {
    const report = parityReport({ engines: { a: 'wasm', b: 'pinets' }, bars: 500, seed: null }, [
      scriptWith('same', []),
      scriptWith('known', [tagged(channel(1, 2), ['Known'])]),
      scriptWith('plain', [tagged(channel(1, 2), ['Known']), tagged(channel(1, 3))]),
    ]);
    expect(report.totals).toEqual({ scripts: 3, same: 1, differing: 2, unexplained: 1 });
    expect(report.steps).toHaveLength(7);
    expect(report.tolerance).toEqual({ relative: 1e-9, absolute: 1e-8 });
  });
});

group('formatValue', () => {
  it('writes na, colours in hex, text quoted and numbers in full', () => {
    expect(formatValue(null)).toBe('na');
    expect(formatValue(0x2196f3ff, 'colors')).toBe('#2196F3FF');
    expect(formatValue(0xff, 'textColor')).toBe('#000000FF');
    expect(formatValue(0x2196f3ff, 'values')).toBe('563540991');
    expect(formatValue(107.00060566709075)).toBe('107.00060566709075');
    expect(formatValue('a "b"')).toBe('"a \\"b\\""');
    expect(formatValue({ points: 9 })).toBe('{"points":9}');
    expect(formatValue(true)).toBe('true');
  });
});

group('describe', () => {
  it('writes a series gap with its bar, values and steps', () => {
    expect(describe(channel(103.5, 103, ALL))).toBe(
      '**Series** plot "P", `values`: 1 bar outside the tolerance; worst at bar 4 (history): ' +
        'A 103.5, B 103, gap 5.0e-1 (rel 4.9e-3). At history, tick 1.',
    );
    expect(describe(colorChannel(BLUE_DV, BLUE_TV))).toBe(
      '**Series** plot "P", `colors`: 3 bars differ; first at bar 0 (history): A #2196F3FF, ' +
        'B #2962FFFF. At history, tick 1.',
    );
  });

  it('names untitled and repeated outputs', () => {
    const missing = (title: string | null, ordinal: number): Finding => ({
      area: 'series',
      output: { kind: 'plot', title, ordinal },
      problem: 'missing',
      missingOn: 'b',
      step: 'history',
      steps: ['history', 'tick 1', 'tick 2', 'tick 2 again', 'tick 3', 'close', 'next bar'],
    });
    expect(describe(missing(null, 1))).toBe(
      '**Series** plot, untitled (2): only on A. At every step.',
    );
    expect(describe(missing('Mean', 0))).toBe('**Series** plot "Mean": only on A. At every step.');
  });

  it('writes compile and run findings', () => {
    expect(
      describe(
        compileFinding(
          { kind: 'threw', message: 'boom' },
          compiled(false, ['PINE2001', 'PINE2002', 'PINE2003', 'PINE2004']),
          'outcome',
        ),
      ),
    ).toBe('**Compile**: A threw: boom; B errors: PINE2001, PINE2002, PINE2003, ….');
    expect(
      describe({
        area: 'outcome',
        a: { kind: 'ran' },
        b: { kind: 'timeout', at: 'tick 1', message: 'no answer within the time limit' },
        step: null,
        steps: [],
      }),
    ).toBe('**Run**: A ran; B timed out at tick 1 (no answer within the time limit).');
    expect(describe({ area: 'run', problem: 'error', a: 'PINE5004', b: null, ...LIVE })).toBe(
      '**Run**, a script error: A "PINE5004", B na (at tick 1). At tick 1, close.',
    );
  });

  it('writes drawing, alert and strategy findings', () => {
    expect(describe(drawingField('text', 'a', 'b'))).toBe(
      '**Drawings**, label `text`: 2 pairs differ first here; the first, #0: A "a", B "b" (at history). At history, tick 1.',
    );
    expect(describe({ area: 'alert', problem: 'count', a: 6, b: 4, ...LIVE })).toBe(
      '**Alerts**: A fired 6, B 4 (at tick 1). At tick 1, close.',
    );
    expect(
      describe({ area: 'strategy', problem: 'count', list: 'openTrades', a: 1, b: 0, ...ALL }),
    ).toBe('**Strategy**, open trades: A has 1, B 0 (at history). At history, tick 1.');
    expect(describe({ area: 'strategy', problem: 'report', a: false, b: true, ...ALL })).toBe(
      '**Strategy**: a report on B only (at history). At history, tick 1.',
    );
    expect(
      describe({
        area: 'strategy',
        problem: 'field',
        list: 'trades',
        field: 'profit',
        pairs: 1,
        index: 2,
        a: 41,
        b: 40,
        ...ALL,
      }),
    ).toBe(
      '**Strategy**, trades `profit`: 1 differs first here; the first, #2: A 41, B 40 (at history). At history, tick 1.',
    );
    expect(
      describe({
        area: 'alert',
        problem: 'field',
        field: 'isConfirmed',
        pairs: 1,
        index: 0,
        a: false,
        b: true,
        ...LIVE,
      }),
    ).toBe(
      '**Alerts**, `isConfirmed`: 1 event differs; the first, #0: A false, B true (at tick 1). At tick 1, close.',
    );
  });

  it('writes series bars and fields', () => {
    expect(
      describe({ area: 'series', output: PLOT, problem: 'bars', a: 502, b: 506, ...LIVE }),
    ).toBe('**Series** plot "P": A has 502 bars, B 506 (at tick 1). At tick 1, close.');
    expect(
      describe({
        area: 'series',
        output: PLOT,
        problem: 'field',
        field: 'color',
        a: BLUE_DV,
        b: BLUE_TV,
        ...ALL,
      }),
    ).toBe(
      '**Series** plot "P", `color`: A #2196F3FF, B #2962FFFF (at history). At history, tick 1.',
    );
    expect(
      describe({ ...channel(1, 0), worst: { bar: 2, a: 1, b: 0, abs: 1, rel: null } } as Finding),
    ).toContain('gap 1.0e+0. At');
  });
});

group('renderMarkdown', () => {
  const report = parityReport({ engines: { a: 'wasm', b: 'pinets' }, bars: 500, seed: 7 }, [
    scriptWith('same', [], { series: { outputs: 3, same: 3, worstRel: 2.1e-10 } }),
    scriptWith('known|pipe', [
      tagged(colorChannel(BLUE_DV, BLUE_TV), ['Named colours', 'Default plot colour']),
    ]),
    scriptWith(
      'broken',
      [tagged(compileFinding(compiled(false, ['PINE2001']), compiled(true), 'outcome'))],
      {
        a: {
          ...scriptWith('x', []).a,
          compile: compiled(false, ['PINE2001']),
          outcome: { kind: 'invalid', code: 'PINE2001' },
        },
        series: { outputs: 0, same: 0, worstRel: null },
      },
    ),
  ]);
  const markdown = renderMarkdown(report);

  it('starts with the totals and one table row per script, in the given order', () => {
    const lines = markdown.split('\n');
    expect(lines[0]).toBe('# Pine engine parity: wasm (A) against pinets (B)');
    expect(markdown).toContain('(the walk of seed 7)');
    expect(markdown).toContain('**Same on both: 1 of 3.** Differing: 2, of which 1 only in ways');
    const rows = lines.filter(
      (line) => line.startsWith('| ') && !line.startsWith('| Script') && !line.startsWith('| ---'),
    );
    expect(rows).toEqual([
      '| same | pine | ok | ok | ran | ran | 3 of 3 (rel ≤ 2.1e-10) | — | — | — | 12 ms | 12 ms |',
      '| known\\|pipe | pine | ok | ok | ran | ran | 2 of 2 | — | — | — | 12 ms | 12 ms |',
      '| broken | pine | errors: PINE2001 | ok | invalid: PINE2001 | ran | — | — | — | — | 12 ms | 12 ms |',
    ]);
  });

  it('then the scripts with differences, worst first, each finding with its §5 tags', () => {
    const sections = markdown.split('\n### ').slice(1);
    expect(sections.map((section) => section.split('\n')[0])).toEqual([
      'broken (pine)',
      'known\\|pipe (pine)',
    ]);
    expect(sections[0]).toContain('1 finding, 1 not in §5.');
    expect(sections[1]).toContain('1 finding, 0 not in §5.');
    expect(sections[1]).toContain('_§5: Named colours; Default plot colour_');
  });

  it('has no differences section when everything is the same', () => {
    const same = renderMarkdown(
      parityReport({ engines: { a: 'wasm', b: 'wasm' }, bars: 10, seed: null }, [
        scriptWith('same', []),
      ]),
    );
    expect(same).not.toContain('## Differences');
    expect(same).toContain('(the corpus walk)');
    expect(same.endsWith('|\n')).toBe(true);
  });

  it('writes the drawing, alert and trade columns', () => {
    const counts = { ...scriptWith('x', []).a, drawings: 4, alerts: 6, trades: 2 };
    const sameAll = renderMarkdown(
      parityReport({ engines: { a: 'a', b: 'b' }, bars: 1, seed: null }, [
        scriptWith('s', [], { a: counts, b: counts }),
      ]),
    );
    expect(sameAll).toContain(
      '| s | pine | ok | ok | ran | ran | 2 of 2 | same (4) | same (6) | same (2) |',
    );
    const differ = renderMarkdown(
      parityReport({ engines: { a: 'a', b: 'b' }, bars: 1, seed: null }, [
        scriptWith(
          'd',
          [
            tagged(drawingField('text', 'a', 'b')),
            tagged(drawingField('x', 1, 2, { kind: 'box' })),
            tagged({ area: 'alert', problem: 'count', a: 1, b: 0, ...LIVE }),
            tagged({ area: 'strategy', problem: 'report', a: true, b: false, ...ALL }),
          ],
          { a: counts, b: counts },
        ),
      ]),
    );
    expect(differ).toContain('| differ: label, box | differ at 2 of 7 steps | differ |');
  });

  it('writes the run column with the first trouble', () => {
    const troubled = { ...scriptWith('x', []).a, trouble: 'trap at close' };
    const timedOut = {
      ...scriptWith('x', []).a,
      compile: { kind: 'timeout', message: 'slow' } as const,
      outcome: { kind: 'timeout', at: 'history', message: 'slow' } as const,
    };
    const text = renderMarkdown(
      parityReport({ engines: { a: 'a', b: 'b' }, bars: 1, seed: null }, [
        scriptWith('t', [], { a: troubled, b: timedOut }),
      ]),
    );
    expect(text).toContain(
      '| t | pine | ok | timed out | ran, trap at close | timed out at history |',
    );
  });
});
