import { BuiltinCatalog } from '@md/protocol/pine';
import { Context } from 'pinets';
import { describe, expect, it } from 'vitest';
import { catalog, knownMembers, PINETS_NAMESPACES } from './catalog.ts';
import { degenViewCatalog } from './test/compile/pinets.ts';

function members(name: string): readonly string[] {
  const namespace = catalog().namespaces.find((entry) => entry.name === name);
  if (namespace === undefined) throw new Error(`no namespace ${name}`);
  return namespace.members;
}

describe('catalog (§4.b "Catalog")', () => {
  it('is a BuiltinCatalog', () => {
    expect(BuiltinCatalog.parse(catalog())).toEqual(catalog());
  });

  it('is built once per realm and frozen', () => {
    const first = catalog();
    expect(catalog()).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.functions)).toBe(true);
    expect(Object.isFrozen(first.namespaces)).toBe(true);
    expect(Object.isFrozen(first.namespaces[0])).toBe(true);
    expect(Object.isFrozen(first.namespaces[0]?.members)).toBe(true);
  });

  it("lists §4.a.7's namespaces in order, with these member counts", () => {
    expect(
      catalog().namespaces.map((namespace) => [namespace.name, namespace.members.length]),
    ).toEqual([
      ['ta', 59],
      ['math', 25],
      ['str', 18],
      ['array', 55],
      ['map', 11],
      ['matrix', 59],
      ['request', 11],
      ['input', 13],
      ['strategy', 14],
      ['label', 21],
      ['line', 21],
      ['box', 29],
      ['table', 22],
      ['linefill', 5],
      ['polyline', 2],
      ['color', 7],
      ['chart', 0],
      ['timeframe', 4],
      ['ticker', 9],
      ['log', 3],
      ['runtime', 1],
    ]);
    expect(catalog().namespaces.map((namespace) => namespace.name)).toEqual([...PINETS_NAMESPACES]);
  });

  it('a namespace lists its functions, sorted, without param, any, constructor and _names', () => {
    expect(members('input')).toEqual([
      'bool',
      'color',
      'enum',
      'float',
      'int',
      'price',
      'session',
      'source',
      'string',
      'symbol',
      'text_area',
      'time',
      'timeframe',
    ]);
    expect(members('timeframe')).toEqual(['change', 'from_seconds', 'in_seconds', 'resolve']);
    expect(members('log')).toEqual(['error', 'info', 'warning']);
    expect(members('polyline')).toEqual(['delete', 'new']);
    expect(members('ta')).toContain('sma');
    expect(members('ta')).toContain('supertrend');
    expect(members('str')).toContain('format');
    // PineTS 0.14.0's private `str` helpers are not Pine functions.
    expect(members('str')).toEqual([
      'contains',
      'endswith',
      'format',
      'format_time',
      'length',
      'lower',
      'match',
      'pos',
      'repeat',
      'replace',
      'replace_all',
      'split',
      'startswith',
      'substring',
      'tonumber',
      'tostring',
      'trim',
      'upper',
    ]);
    for (const namespace of catalog().namespaces) {
      expect([...namespace.members].sort()).toEqual(namespace.members);
      for (const member of namespace.members) {
        expect(['param', 'any', 'constructor']).not.toContain(member);
        expect(member.startsWith('_')).toBe(false);
      }
    }
  });

  it('keeps the values PineTS holds as functions out of the functions', () => {
    const { functions, constants, variables, namespaces } = catalog();
    for (const name of ['color.red', 'math.pi', 'strategy.long', 'strategy.netprofit', 'ta.obv']) {
      expect(functions, name).not.toContain(name);
      expect([...constants, ...variables], name).toContain(name);
    }
    // Pine has `ta.tr` as a value and `ta.tr(handle_na)` as a call.
    expect(functions).toContain('ta.tr');
    expect(variables).toContain('ta.tr');
    expect(functions.filter((name) => /[A-Z]/.test(name))).toEqual([]);
    expect(namespaces.find((namespace) => namespace.name === 'color')?.members).toEqual([
      'b',
      'from_gradient',
      'g',
      'new',
      'r',
      'rgb',
      't',
    ]);
  });

  it('leaves out what is not a function (label.style_*, label.all, timeframe.period)', () => {
    expect(members('label')).not.toContain('style_none');
    expect(members('label')).not.toContain('all');
    expect(members('timeframe')).not.toContain('period');
    expect(members('label')).toContain('new');
  });

  it('functions: every NS.member plus the context-bound functions, sorted', () => {
    const { functions, namespaces } = catalog();
    expect(functions).toHaveLength(409);
    expect([...functions].sort()).toEqual(functions);
    expect(functions.filter((name) => !name.includes('.'))).toEqual([
      'alert',
      'alertcondition',
      'barcolor',
      'bgcolor',
      'fill',
      'fixnan',
      'hline',
      'indicator',
      'library',
      'max_bars_back',
      'na',
      'nz',
      'plot',
      'plotarrow',
      'plotbar',
      'plotcandle',
      'plotchar',
      'plotshape',
      'strategy',
      'timestamp',
    ]);
    const dotted = namespaces.flatMap((namespace) =>
      namespace.members.map((member) => `${namespace.name}.${member}`),
    );
    expect(functions.filter((name) => name.includes('.'))).toEqual([...dotted].sort());
    expect(functions).toContain('ta.sma');
    expect(functions).toContain('request.security');
    expect(functions).toContain('strategy.entry');
  });

  it('the context-bound functions are on ctx.pine', () => {
    const pine = new Context({ marketData: [], source: [] }).pine;
    for (const name of catalog().functions.filter((entry) => !entry.includes('.'))) {
      expect(name in pine).toBe(true);
    }
  });

  it("constants: Types.ts's enums, the style getters, alert.freq_* and the 17 colours", () => {
    const { constants } = catalog();
    expect(constants).toHaveLength(232);
    expect([...constants].sort()).toEqual(constants);
    const perNamespace: Record<string, number> = {};
    for (const name of constants) {
      const namespace = name.slice(0, name.lastIndexOf('.'));
      perNamespace[namespace] = (perNamespace[namespace] ?? 0) + 1;
    }
    expect(perNamespace).toEqual({
      adjustment: 3,
      alert: 3,
      backadjustment: 3,
      barmerge: 4,
      color: 17,
      currency: 56,
      dayofweek: 7,
      display: 6,
      dividends: 5,
      earnings: 7,
      extend: 4,
      font: 2,
      format: 5,
      hline: 3,
      label: 21,
      line: 6,
      location: 5,
      math: 4,
      order: 2,
      plot: 14,
      position: 9,
      scale: 3,
      settlement_as_close: 3,
      shape: 12,
      size: 6,
      splits: 2,
      strategy: 5,
      text: 10,
      xloc: 2,
      yloc: 3,
    });
    expect(
      constants.filter((name) => name.startsWith('order.') || name.startsWith('alert.')),
    ).toEqual([
      'alert.freq_all',
      'alert.freq_once_per_bar',
      'alert.freq_once_per_bar_close',
      'order.ascending',
      'order.descending',
    ]);
    expect(constants.filter((name) => name.startsWith('dayofweek.'))).toEqual([
      'dayofweek.friday',
      'dayofweek.monday',
      'dayofweek.saturday',
      'dayofweek.sunday',
      'dayofweek.thursday',
      'dayofweek.tuesday',
      'dayofweek.wednesday',
    ]);
    expect(constants.filter((name) => name.startsWith('hline.'))).toEqual([
      'hline.style_dashed',
      'hline.style_dotted',
      'hline.style_solid',
    ]);
    expect(constants.filter((name) => name.startsWith('display.'))).toEqual([
      'display.all',
      'display.data_window',
      'display.none',
      'display.pane',
      'display.price_scale',
      'display.status_line',
    ]);
    for (const name of [
      'color.red',
      'color.teal',
      'shape.circle',
      'location.abovebar',
      'size.small',
      'format.price',
      'xloc.bar_time',
      'yloc.price',
      'extend.both',
      'text.align_left',
      'font.family_monospace',
      'position.top_right',
      'barmerge.gaps_off',
      'currency.EUR',
      'scale.right',
      'adjustment.splits',
      'plot.style_line',
      'plot.linestyle_dashed',
      'line.style_arrow_both',
      'label.style_label_down',
    ]) {
      expect(constants).toContain(name);
    }
  });

  it("variables and types are DegenView's lists (program.json's catalog)", () => {
    const degenView = degenViewCatalog();
    expect(catalog().variables).toEqual(degenView.variables);
    expect(catalog().types).toEqual(degenView.types);
  });

  it('shares with DegenView the namespaces both run (a sample of functions)', () => {
    const degenView = degenViewCatalog();
    for (const name of ['ta.sma', 'ta.ema', 'math.max', 'str.format', 'array.push', 'input.int']) {
      expect(degenView.functions).toContain(name);
      expect(catalog().functions).toContain(name);
    }
  });
});

describe('knownMembers (§4.a.7)', () => {
  it('has every namespace, and every name `in` accepts on the probe context', () => {
    const known = knownMembers();
    expect([...known.keys()]).toEqual([...PINETS_NAMESPACES]);
    const pine = new Context({ marketData: [], source: [] }).pine;
    for (const [name, names] of known) {
      for (const member of names) expect(member in pine[name]).toBe(true);
    }
  });

  it('takes functions and other members alike, inherited ones included', () => {
    const known = knownMembers();
    expect(known.get('ta')?.has('sma')).toBe(true);
    expect(known.get('label')?.has('style_none')).toBe(true);
    expect(known.get('chart')?.has('point')).toBe(true);
    expect(known.get('ta')?.has('toString')).toBe(true);
    expect(known.get('ta')?.has('nosuch')).toBe(false);
    expect(known.get('ta')?.size).toBe(81);
    expect(knownMembers()).toBe(known);
  });

  it('holds every catalog member', () => {
    const known = knownMembers();
    for (const namespace of catalog().namespaces) {
      for (const member of namespace.members) {
        expect(known.get(namespace.name)?.has(member)).toBe(true);
      }
    }
  });
});
