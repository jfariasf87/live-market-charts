import { lex } from '@md/pine-lang/lexer';
import {
  CompileResult,
  type Diagnostic,
  type InputDefinition,
  MAX_SOURCE_LENGTH,
} from '@md/protocol/pine';
import { Indicator } from 'pinets';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compile, compileSource } from './compile.ts';
import { DIAGNOSTIC_CODES, ZERO_RANGE } from './diagnostics.ts';
import { compileExchanges, librariesOf, sessionInstance } from './test/compile/pinets.ts';

const HEAD = '//@version=6\nindicator("T")\n';

/** An input as compile lists it, with every field a test does not name at its empty value. */
function input(fields: Partial<InputDefinition> & Pick<InputDefinition, 'id'>): InputDefinition {
  return {
    kind: 'int',
    control: 'standard',
    defaultValue: { kind: 'int', value: 0 },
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

/** `compile`, checked against the protocol's schema. */
async function compiled(source: string, libraries: Record<string, string> = {}) {
  return CompileResult.parse(await compile(source, { libraries: librariesOf(libraries) }));
}

function codes(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((diagnostic) => diagnostic.code);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("compile on program.json's sources (DegenView's answers)", () => {
  const [strategy, broken] = compileExchanges();

  it('the strategy S: declaration, inputs and alert sites are DegenView’s', async () => {
    if (strategy === undefined) throw new Error('program.json has no first compile');
    const result = await compiled(strategy.source, strategy.libraries);
    expect(result.declaration).toEqual(strategy.response.declaration);
    expect(result.inputs).toEqual(strategy.response.inputs);
    expect(result.alertSites).toEqual(strategy.response.alertSites);
  });

  it('the strategy S, difference (§5 "Compile errors"): no warning for the ignored margin_long', async () => {
    if (strategy === undefined) throw new Error('program.json has no first compile');
    expect(codes(strategy.response.diagnostics)).toEqual(['PINE7001']);
    expect(strategy.response.diagnostics[0]?.message).toContain('`margin_long` is ignored');
    const result = await compiled(strategy.source, strategy.libraries);
    expect(result.diagnostics).toEqual([]);
  });

  it('Broken: the declaration is read though the source does not parse', async () => {
    if (broken === undefined) throw new Error('program.json has no second compile');
    const result = await compiled(broken.source, broken.libraries);
    expect(result.declaration).toEqual(broken.response.declaration);
    expect(result.inputs).toEqual([]);
    expect(result.alertSites).toEqual([]);
  });

  it('Broken, difference (§4.b worked example): PINE5001 where DegenView said PINE2008', async () => {
    if (broken === undefined) throw new Error('program.json has no second compile');
    const [degenView] = broken.response.diagnostics;
    expect(degenView?.code).toBe('PINE2008');
    const result = await compiled(broken.source, broken.libraries);
    expect(result.diagnostics).toEqual([
      {
        code: 'PINE5001',
        severity: 'error',
        category: 'syntax',
        message: 'The script ends before this statement is complete.',
        range: degenView?.range,
      },
    ]);
    expect(degenView?.range).toEqual({
      start: { line: 3, column: 11, offset: 43 },
      end: { line: 3, column: 11, offset: 43 },
    });
  });

  it("session.json's instance source: the declaration DegenView created it with", async () => {
    const session = sessionInstance();
    const result = await compiled(session.source);
    expect(result.declaration).toEqual(session.declaration);
    expect(result.diagnostics).toEqual([]);
    expect(result.alertSites).toEqual([
      {
        frequency: 'all',
        isCondition: false,
        range: {
          start: { line: 10, column: 1, offset: 298 },
          end: { line: 10, column: 6, offset: 303 },
        },
        title: null,
        message: null,
      },
    ]);
  });
});

describe('compile: the steps before PineTS stop it (§4.b.1 to §4.b.4)', () => {
  function spyOnPineTs() {
    return vi.spyOn(Indicator.prototype, 'prepare');
  }

  it('§4.b.1: no version line is PINE0001, and PineTS is never called (B1)', async () => {
    const prepare = spyOnPineTs();
    const result = await compiled('indicator("No version")\nlen = input.int(3)\nplot(close)');
    expect(result.diagnostics).toEqual([
      {
        code: 'PINE0001',
        severity: 'error',
        category: 'semantic',
        message: "Add //@version=6 as the script's first line: a script without it cannot run.",
        range: ZERO_RANGE,
      },
    ]);
    expect(result.inputs).toEqual([]);
    expect(result.declaration.title).toBe('No version');
    expect(result.declaration.pineVersion).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('§4.b.1: version 4 is PINE0002 and PineTS is not called', async () => {
    const prepare = spyOnPineTs();
    const result = await compiled('//@version=4\nindicator("Old")\nplot(close)');
    expect(codes(result.diagnostics)).toEqual(['PINE0002']);
    expect(result.diagnostics[0]?.message).toBe(
      'Pine Script version 4 is not supported: use version 5 or 6.',
    );
    expect(result.declaration.pineVersion).toBe(4);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('§4.b.1: the version may sit on any line, and version 5 compiles', async () => {
    const result = await compiled(
      'indicator("Five")\n// @version = 5\nlen = input.int(3)\nplot(len)',
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.declaration.pineVersion).toBe(5);
    expect(result.inputs).toEqual([input({ id: 'len', defaultValue: { kind: 'int', value: 3 } })]);
  });

  it('§4.b.2: a source past MAX_SOURCE_LENGTH is PINE8001 alone', async () => {
    const prepare = spyOnPineTs();
    const source = `${HEAD}plot(close)\n//${'x'.repeat(MAX_SOURCE_LENGTH)}`;
    const result = await compile(source);
    expect(result.diagnostics).toEqual(lex(source).diagnostics);
    expect(codes(result.diagnostics)).toEqual(['PINE8001']);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('§4.b.2: the length is in UTF-16 code units, which the lexer alone would let through', async () => {
    const prepare = spyOnPineTs();
    const source = `${HEAD}plot(close)\n//${'😀'.repeat(MAX_SOURCE_LENGTH / 2)}`;
    expect(lex(source).diagnostics).toEqual([]);
    const result = await compile(source);
    expect(codes(result.diagnostics)).toEqual(['PINE8001']);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('§4.b.2: nesting past the limit is PINE8009 from checkNesting', async () => {
    const prepare = spyOnPineTs();
    const source = `${HEAD}x = ${'('.repeat(300)}1${')'.repeat(300)}\nplot(x)`;
    const result = await compiled(source);
    expect(result.diagnostics).toEqual([
      {
        code: 'PINE8009',
        severity: 'error',
        category: 'resource',
        message: 'Expression nesting exceeds the maximum bracket depth of 256.',
        range: {
          start: { line: 3, column: 261, offset: 288 },
          end: { line: 3, column: 262, offset: 289 },
        },
      },
    ]);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("§4.b.3: the lexer's errors are the diagnostics, before the scanner's", async () => {
    const prepare = spyOnPineTs();
    const source = '//@version=6\nindicator("A")\nindicator("B")\nx = "open\nplot(close)';
    const result = await compiled(source);
    expect(result.diagnostics).toEqual(lex(source).diagnostics);
    expect(codes(result.diagnostics)).toEqual(['PINE1003']);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("§4.b.4: the scanner's errors stop it (PINE3001, PINE5006, PINE5007, PINE9001)", async () => {
    const prepare = spyOnPineTs();
    const cases: [string, string[]][] = [
      ['//@version=6\nindicator("A")\nindicator("B")\nplot(close)', ['PINE3001']],
      [`${HEAD}plot(ta.nosuch(close))`, ['PINE5006']],
      [`${HEAD}if close > open\n    alertcondition(true, "x")\nplot(close)`, ['PINE5007']],
      ['//@version=6\nindicator("T", nosuch = 1)\nplot(close)', ['PINE9001']],
    ];
    for (const [source, expected] of cases) {
      const result = await compiled(source);
      expect(codes(result.diagnostics)).toEqual(expected);
      expect(result.inputs).toEqual([]);
    }
    expect(prepare).not.toHaveBeenCalled();
  });

  it('§4.b.4: PINE5006 uses the probed members: a member PineTS has passes', async () => {
    const result = await compiled(`${HEAD}plot(ta.sma(close, 3))\nplot(ta.nosuch(close))`);
    expect(result.diagnostics).toEqual([
      {
        code: 'PINE5006',
        severity: 'error',
        category: 'semantic',
        message: 'ta.nosuch is not a function PineTS runs.',
        range: {
          start: { line: 4, column: 6, offset: 56 },
          end: { line: 4, column: 15, offset: 65 },
        },
      },
    ]);
  });
});

describe('compile: PineTS (§4.b.5) and the result (§4.b.7)', () => {
  it("a PineTS error is one diagnostic by §4.b's table, and no inputs are listed", async () => {
    const result = await compiled(`${HEAD}len = input.int(3)\nplot(foo)`);
    expect(result.diagnostics).toEqual([
      {
        code: 'PINE5003',
        severity: 'error',
        category: 'semantic',
        message: 'foo is not defined.',
        range: {
          start: { line: 4, column: 6, offset: 52 },
          end: { line: 4, column: 9, offset: 55 },
        },
      },
    ]);
    expect(result.inputs).toEqual([]);
  });

  it('PineTS errors the lexer lets through: an unexpected line break, an indentation error', async () => {
    const newline = await compiled(`${HEAD}if\n    x = 1\nplot(close)`);
    expect(codes(newline.diagnostics)).toEqual(['PINE5001']);
    expect(newline.diagnostics[0]?.message).toBe('Unexpected line break.');
    const indentation = await compiled(`${HEAD}if close > open\n        x = 1\nplot(close)`);
    expect(codes(indentation.diagnostics)).toEqual(['PINE5002']);
  });

  it('resolves imports through the LibrarySource, version-gated (§4.b.1)', async () => {
    const source = `${HEAD}import me/Half/1 as h\nplot(h.half(close))`;
    const library = '//@version=6\nlibrary("Half")\nexport half(float x) => x / 2';
    expect((await compiled(source, { 'me/Half/1': library })).diagnostics).toEqual([]);
    const unversioned = library.replace('//@version=6\n', '');
    const refused = await compiled(source, { 'me/Half/1': unversioned });
    expect(refused.diagnostics).toEqual([
      {
        code: 'PINE5005',
        severity: 'error',
        category: 'semantic',
        message: 'Import "me/Half/1" could not be resolved: the import resolver returned no source',
        range: ZERO_RANGE,
      },
    ]);
  });

  it('without a LibrarySource an import is PINE5005', async () => {
    const result = await compile(`${HEAD}import me/Half/1 as h\nplot(h.half(close))`);
    expect(codes(result.diagnostics)).toEqual(['PINE5005']);
    expect(result.diagnostics[0]?.message).toContain('no import resolver is configured');
  });

  it('a library compiles: its declaration, no diagnostics', async () => {
    const result = await compiled('//@version=6\nlibrary("Lib")\nexport f(float x) => x * 2');
    expect(result.diagnostics).toEqual([]);
    expect(result.declaration.scriptType).toBe('library');
    expect(result.declaration.title).toBe('Lib');
  });

  it('alert sites are the scanner’s, without PineTS’s ids', async () => {
    const result = await compiled(
      `${HEAD}alert("a")\nalertcondition(close > open, "T", "M")\nalert("b", alert.freq_all)`,
    );
    expect(result.alertSites).toEqual([
      {
        frequency: 'once_per_bar',
        isCondition: false,
        range: {
          start: { line: 3, column: 1, offset: 28 },
          end: { line: 3, column: 6, offset: 33 },
        },
        title: null,
        message: 'a',
      },
      {
        frequency: 'all',
        isCondition: true,
        range: {
          start: { line: 4, column: 1, offset: 39 },
          end: { line: 4, column: 15, offset: 53 },
        },
        title: 'T',
        message: 'M',
      },
      {
        frequency: 'all',
        isCondition: false,
        range: {
          start: { line: 5, column: 1, offset: 78 },
          end: { line: 5, column: 6, offset: 83 },
        },
        title: null,
        message: 'b',
      },
    ]);
    for (const site of result.alertSites) expect(Object.keys(site)).not.toContain('pinetsId');
  });

  it('alert sites are listed when a step fails, inputs are not', async () => {
    const result = await compiled(`${HEAD}len = input.int(3)\nalert("a")\nplot(foo)`);
    expect(codes(result.diagnostics)).toEqual(['PINE5003']);
    expect(result.alertSites.map((site) => site.message)).toEqual(['a']);
    expect(result.inputs).toEqual([]);
  });

  it('warnings follow in input order and keep the inputs listed', async () => {
    const source = `${HEAD}a = input.int(1, active = close > 0)\nb = input.int(2)\nc = input.int(3, active = b)`;
    const result = await compiled(source);
    expect(codes(result.diagnostics)).toEqual(['PINE7001', 'PINE7001']);
    expect(result.diagnostics.map((d) => d.range.start.line)).toEqual([3, 5]);
    expect(result.inputs.map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('compileSource keeps the scan, the prepared script and each input’s metadata', async () => {
    const source = `${HEAD}on = input.bool(true)\nlen = input.int(3, active = on)\nplot(len)`;
    const result = await compileSource(source);
    expect(result.indicator).toBeInstanceOf(Indicator);
    expect(result.scan.inputs.map((i) => i.id)).toEqual(['on', 'len']);
    expect(result.inputs.map((i) => [i.meta.id, i.scanned.id, i.condition])).toEqual([
      ['in_0', 'on', null],
      ['in_1', 'len', { kind: 'input', id: 'on' }],
    ]);
    const failed = await compileSource(`${HEAD}plot(foo)`);
    expect(failed.indicator).toBeNull();
    expect(failed.inputs).toEqual([]);
  });

  it('every code compile reports is on the §4.b.4 list', async () => {
    const sources = [
      'indicator("T")',
      '//@version=4\nindicator("T")',
      `${HEAD}x = "a`,
      `${HEAD}plot(ta.nosuch(close))`,
      `${HEAD}plot(foo)`,
      `${HEAD}a = input.int(1, active = close > 0)`,
    ];
    for (const source of sources) {
      const result = await compile(source);
      for (const code of codes(result.diagnostics)) {
        expect(DIAGNOSTIC_CODES as readonly string[]).toContain(code);
      }
    }
  });
});

describe('compile: the inputs table of §4.b.8', () => {
  async function inputsOf(body: string): Promise<InputDefinition[]> {
    const result = await compiled(`${HEAD}${body}\nplot(close)`);
    expect(result.diagnostics).toEqual([]);
    return result.inputs;
  }

  it('input.int: int, standard, {int}; its options as {int}; every meta field', async () => {
    expect(
      await inputsOf(
        'a = input.int(5, "A", minval = 1, maxval = 50, step = 2, tooltip = "tip", inline = "row", group = "G", confirm = true, options = [1, 5, 10])',
      ),
    ).toEqual([
      input({
        id: 'a',
        defaultValue: { kind: 'int', value: 5 },
        title: 'A',
        tooltip: 'tip',
        group: 'G',
        inline: 'row',
        confirm: true,
        minValue: 1,
        maxValue: 50,
        step: 2,
        options: [
          { kind: 'int', value: 1 },
          { kind: 'int', value: 5 },
          { kind: 'int', value: 10 },
        ],
      }),
    ]);
  });

  it('input.float: {float}, or {int} for an int literal; options {int} when whole', async () => {
    expect(
      await inputsOf(
        'b = input.float(1.5, "B", options = [1, 1.5, 2])\nc = input.float(2)\nd = input.float(5.0)\ne = input.float(-2)',
      ),
    ).toEqual([
      input({
        id: 'b',
        kind: 'float',
        defaultValue: { kind: 'float', value: 1.5 },
        title: 'B',
        options: [
          { kind: 'int', value: 1 },
          { kind: 'float', value: 1.5 },
          { kind: 'int', value: 2 },
        ],
      }),
      input({ id: 'c', kind: 'float', defaultValue: { kind: 'int', value: 2 } }),
      input({ id: 'd', kind: 'float', defaultValue: { kind: 'float', value: 5 } }),
      input({ id: 'e', kind: 'float', defaultValue: { kind: 'int', value: -2 } }),
    ]);
  });

  it('input.price: float with the price control, defaults as input.float', async () => {
    expect(await inputsOf('p = input.price(100, "P")\nq = input.price(2.5)')).toEqual([
      input({
        id: 'p',
        kind: 'float',
        control: 'price',
        defaultValue: { kind: 'int', value: 100 },
        title: 'P',
      }),
      input({
        id: 'q',
        kind: 'float',
        control: 'price',
        defaultValue: { kind: 'float', value: 2.5 },
      }),
    ]);
  });

  it('input.bool and input.string, with string options', async () => {
    expect(
      await inputsOf(
        'on = input.bool(false, "On")\ns = input.string("x", "S", options = ["x", "y"])',
      ),
    ).toEqual([
      input({ id: 'on', kind: 'bool', defaultValue: { kind: 'bool', value: false }, title: 'On' }),
      input({
        id: 's',
        kind: 'string',
        defaultValue: { kind: 'string', value: 'x' },
        title: 'S',
        options: [
          { kind: 'string', value: 'x' },
          { kind: 'string', value: 'y' },
        ],
      }),
    ]);
  });

  it('input.color: the packed colour (#F23645FF → 4063643135), transparency kept', async () => {
    expect(
      await inputsOf(
        'a = input.color(#F23645)\nb = input.color(color.new(color.red, 50))\nc = input.color(#11223344)',
      ),
    ).toEqual([
      input({ id: 'a', kind: 'color', defaultValue: { kind: 'color', value: 4063643135 } }),
      input({ id: 'b', kind: 'color', defaultValue: { kind: 'color', value: 0xf2364580 } }),
      input({ id: 'c', kind: 'color', defaultValue: { kind: 'color', value: 0x11223344 } }),
    ]);
  });

  it('input.source: a string with a {source} default and no options', async () => {
    expect(await inputsOf('src = input.source(hlc3, "Src")')).toEqual([
      input({
        id: 'src',
        kind: 'string',
        defaultValue: { kind: 'source', value: 'hlc3' },
        title: 'Src',
      }),
    ]);
  });

  it('input.enum: Enum.member strings, the options as written, titles as declared', async () => {
    const enums = 'enum Mode\n    fast = "Fast"\n    slow\n    mid = "Middle"\n';
    expect(
      await inputsOf(
        `${enums}p = input.enum(Mode.slow, "P", options = [Mode.slow, Mode.fast])\nq = input.enum(Mode.fast, "Q")`,
      ),
    ).toEqual([
      input({
        id: 'p',
        kind: 'string',
        defaultValue: { kind: 'string', value: 'Mode.slow' },
        title: 'P',
        options: [
          { kind: 'string', value: 'Mode.slow' },
          { kind: 'string', value: 'Mode.fast' },
        ],
        optionTitles: ['slow', 'Fast'],
      }),
      input({
        id: 'q',
        kind: 'string',
        defaultValue: { kind: 'string', value: 'Mode.fast' },
        title: 'Q',
        options: [
          { kind: 'string', value: 'Mode.fast' },
          { kind: 'string', value: 'Mode.slow' },
          { kind: 'string', value: 'Mode.mid' },
        ],
        optionTitles: ['Fast', 'slow', 'Middle'],
      }),
    ]);
  });

  it('input.enum of an enum the scanner does not see: options titled by member name', async () => {
    const library =
      '//@version=6\nlibrary("Modes")\nexport enum Mode\n    fast = "Fast"\n    slow = "Slow"\nexport f(float x) => x';
    const result = await compiled(
      `${HEAD}import me/Modes/1 as m\nq = input.enum(m.Mode.fast, "Q", options = [m.Mode.fast, m.Mode.slow])\nr = input.enum(m.Mode.slow, "R")\nplot(close)`,
      { 'me/Modes/1': library },
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inputs).toEqual([
      input({
        id: 'q',
        kind: 'string',
        defaultValue: { kind: 'string', value: 'm.Mode.fast' },
        title: 'Q',
        options: [
          { kind: 'string', value: 'm.Mode.fast' },
          { kind: 'string', value: 'm.Mode.slow' },
        ],
        optionTitles: ['fast', 'slow'],
      }),
      input({
        id: 'r',
        kind: 'string',
        defaultValue: { kind: 'string', value: 'm.Mode.slow' },
        title: 'R',
      }),
    ]);
  });

  it('input.time: time with an {int} default of epoch ms', async () => {
    expect(
      await inputsOf(
        't = input.time(timestamp("2024-01-01"), "T", confirm = true)\nu = input.time(1700000000000)',
      ),
    ).toEqual([
      input({
        id: 't',
        kind: 'time',
        defaultValue: { kind: 'int', value: 1704067200000 },
        title: 'T',
        confirm: true,
      }),
      input({ id: 'u', kind: 'time', defaultValue: { kind: 'int', value: 1700000000000 } }),
    ]);
  });

  it('input.symbol, input.timeframe, input.session, input.text_area: strings with their control', async () => {
    expect(
      await inputsOf(
        'f = input.symbol("BINANCE:BTCUSDT")\ng = input.timeframe("60", options = ["60", "240"])\nh = input.session("0930-1600")\ni = input.text_area("hello")',
      ),
    ).toEqual([
      input({
        id: 'f',
        kind: 'string',
        control: 'symbol',
        defaultValue: { kind: 'string', value: 'BINANCE:BTCUSDT' },
      }),
      input({
        id: 'g',
        kind: 'string',
        control: 'timeframe',
        defaultValue: { kind: 'string', value: '60' },
        options: [
          { kind: 'string', value: '60' },
          { kind: 'string', value: '240' },
        ],
      }),
      input({
        id: 'h',
        kind: 'string',
        control: 'session',
        defaultValue: { kind: 'string', value: '0930-1600' },
      }),
      input({
        id: 'i',
        kind: 'string',
        control: 'text_area',
        defaultValue: { kind: 'string', value: 'hello' },
      }),
    ]);
  });

  it('input() by the type PineTS reads: int, float, source (a float), bool, string, color', async () => {
    expect(
      await inputsOf(
        'j = input(10, "J")\nk = input(1.25)\nl = input(close)\nm = input(true)\nn = input("s")\no = input(color.blue)\np = input(2.0)',
      ),
    ).toEqual([
      input({ id: 'j', defaultValue: { kind: 'int', value: 10 }, title: 'J' }),
      input({ id: 'k', kind: 'float', defaultValue: { kind: 'float', value: 1.25 } }),
      input({ id: 'l', kind: 'float', defaultValue: { kind: 'source', value: 'close' } }),
      input({ id: 'm', kind: 'bool', defaultValue: { kind: 'bool', value: true } }),
      input({ id: 'n', kind: 'string', defaultValue: { kind: 'string', value: 's' } }),
      input({ id: 'o', kind: 'color', defaultValue: { kind: 'color', value: 0x2962ffff } }),
      input({ id: 'p', kind: 'float', defaultValue: { kind: 'float', value: 2 } }),
    ]);
  });

  it('an inline input (inside an expression) is left out', async () => {
    expect(await inputsOf('a = input.int(1)\nv = ta.sma(close, input.int(7, "Inline"))')).toEqual([
      input({ id: 'a', defaultValue: { kind: 'int', value: 1 } }),
    ]);
  });

  it('a default PineTS cannot read (the script computes it) leaves the input out', async () => {
    expect(await inputsOf('LEN = 3\nLEN := 4\na = input.int(LEN)\nb = input.int(5)')).toEqual([
      input({ id: 'b', defaultValue: { kind: 'int', value: 5 } }),
    ]);
  });

  it('inputs in an if/else chain and in var are listed; a name declared twice once', async () => {
    expect(
      await inputsOf(
        'var n = input.int(5)\nif close > open\n    m = input.int(4, "M")\nelse\n    m = input.int(6, "M2")',
      ),
    ).toEqual([
      input({ id: 'n', defaultValue: { kind: 'int', value: 5 } }),
      input({ id: 'm', defaultValue: { kind: 'int', value: 4 }, title: 'M' }),
    ]);
  });

  it('hasActiveCondition: true for a condition that survives §4.c, else false', async () => {
    const inputs = await inputsOf(
      'on = input.bool(true)\na = input.int(1, active = on)\nb = input.int(2, active = true)\nc = input.int(3, active = not on)',
    );
    expect(inputs.map((i) => [i.id, i.hasActiveCondition])).toEqual([
      ['on', false],
      ['a', true],
      ['b', false],
      ['c', true],
    ]);
  });
});
