// Ported from DegenView src/pine_studio/editor/completion.rs (GPL-3.0-only).
import type { BuiltinCatalog } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { type Completion, completeAt } from './index.ts';

const TEST_CATALOG: BuiltinCatalog = {
  functions: [
    'color',
    'color.new',
    'color.rgb',
    'math.abs',
    'math.max',
    'plot',
    'ta.alma',
    'ta.atr',
    'ta.ema',
    'ta.mfi',
    'ta.pivot_point_levels',
    'ta.pivothigh',
    'ta.pivotlow',
    'ta.sma',
    'ta.stoch',
    'ta.valuewhen',
  ],
  variables: ['bar_index', 'barstate.isfirst', 'box.all', 'close', 'open', 'ta.obv'],
  constants: ['color.blue', 'color.red', 'display.all', 'display.none', 'shape.circle'],
  types: [
    'array',
    'bool',
    'box',
    'color',
    'float',
    'int',
    'label',
    'line',
    'map',
    'string',
    'table',
  ],
  namespaces: [
    { name: 'color', members: ['new', 'rgb'] },
    { name: 'math', members: ['abs', 'max'] },
    {
      name: 'ta',
      members: [
        'alma',
        'atr',
        'ema',
        'mfi',
        'pivot_point_levels',
        'pivothigh',
        'pivotlow',
        'sma',
        'stoch',
        'valuewhen',
      ],
    },
  ],
};

function complete(source: string, caret: number, explicit: boolean): Completion | null {
  return completeAt(source, caret, explicit, TEST_CATALOG);
}

function labels(completion: Completion | null): string[] {
  return completion?.items.map((item) => item.label) ?? [];
}

describe('completeAt (ported from DegenView completion.rs)', () => {
  it('two_letters_trigger_and_one_does_not', () => {
    expect(complete('cl', 2, false)).not.toBeNull();
    expect(complete('c', 1, false)).toBeNull();
    expect(complete('c', 1, true)).not.toBeNull();
    // Explicit request with empty prefix also offers suggestions.
    expect(complete('', 0, true)).not.toBeNull();
  });

  it('a_dot_lists_the_namespace_members', () => {
    const found = complete('x = ta.', 7, false);
    expect(found).not.toBeNull();
    expect(found?.from).toBe(4);
    expect(found?.to).toBe(7);
    const names = labels(found);
    expect(names).toContain('ta.sma');
    expect(names).toContain('ta.atr');
    expect(names.every((l) => l.startsWith('ta.'))).toBe(true);

    const narrowed = complete('x = ta.pi', 9, false);
    expect(labels(narrowed)).toEqual(['ta.pivot_point_levels', 'ta.pivothigh', 'ta.pivotlow']);
  });

  it('the_newer_ta_names_are_offered_with_the_right_kinds', () => {
    const found = complete('x = ta.', 7, false);
    expect(found).not.toBeNull();
    for (const name of ['ta.alma', 'ta.valuewhen', 'ta.stoch', 'ta.obv']) {
      expect(labels(found)).toContain(name);
    }
    const obv = found?.items.find((item) => item.label === 'ta.obv');
    const mfi = found?.items.find((item) => item.label === 'ta.mfi');
    expect(obv?.kind).toBe('variable');
    expect(obv?.callable).toBe(false);
    expect(mfi?.kind).toBe('function');
    expect(mfi?.callable).toBe(true);

    const box = complete('box.', 4, false);
    const boxAll = box?.items.find((item) => item.label === 'box.all');
    expect(boxAll?.kind).toBe('variable');
  });

  it('namespaces_appear_once_and_your_own_names_lead', () => {
    const source = 'close_ma = 1\nplot(cl';
    const found = complete(source, source.length, false);
    expect(labels(found)).toEqual(['close_ma', 'close']);

    const colour = complete('co', 2, false);
    expect(labels(colour).filter((n) => n === 'color')).toHaveLength(1);

    const ns = complete('ma', 2, false);
    expect(ns?.items.some((i) => i.label === 'math' && i.kind === 'namespace')).toBe(true);
  });

  it('declared_names_shadow_builtins_and_stay_quiet_in_text', () => {
    const found = complete('close = 1\nclo', 13, false);
    expect(found?.items[0]?.kind).toBe('user');
    expect(found?.items[0]?.badge).toBe('u');
    expect(found?.items[0]?.detail).toBe('your symbol');
    expect(found?.items.filter((i) => i.label === 'close')).toHaveLength(1);

    expect(complete('// clo', 6, false)).toBeNull();
    expect(complete('// clo', 6, true)).toBeNull();
    expect(complete('s = "clo', 8, false)).toBeNull();
    expect(complete('s = "clo', 8, true)).toBeNull();
    expect(complete('s = "clo"', 8, true)).toBeNull();
    expect(complete('12', 2, false)).toBeNull();
  });

  it('functions_are_callable_and_other_names_are_not', () => {
    const found = complete('color.', 6, false);
    expect(found).not.toBeNull();
    const isCallable = (label: string) =>
      found?.items.find((item) => item.label === label)?.callable;
    expect(isCallable('color.new')).toBe(true);
    expect(isCallable('color.rgb')).toBe(true);
    expect(isCallable('color.red')).toBe(false);

    const namespaces = complete('ta', 2, false);
    expect(namespaces?.items.every((i) => i.kind !== 'namespace' || !i.callable)).toBe(true);

    const fnSource = 'half(x) => x / 2\nlevel = 1\nhal';
    const own = complete(fnSource, fnSource.length, false);
    expect(own?.items.some((i) => i.label === 'half' && i.callable)).toBe(true);

    const varSource = 'level = 1\nlev';
    const value = complete(varSource, varSource.length, false);
    expect(value?.items.some((i) => i.label === 'level' && !i.callable)).toBe(true);
  });

  it('an_exact_lone_match_offers_nothing', () => {
    expect(complete('barstate.isfirst', 16, false)).toBeNull();
  });

  it('keeps UTF-16 replacement ranges accurate with CRLF and astral characters', () => {
    const source = '// 🙂🙂\r\nmsg = "🚀"\r\nx = ta.sm';
    const found = complete(source, source.length, false);
    expect(found).not.toBeNull();
    expect(found?.from).toBe(source.indexOf('ta.sm'));
    expect(found?.to).toBe(source.length);
    expect(source.slice(found?.from ?? 0, found?.to ?? 0)).toBe('ta.sm');
    expect(labels(found)).toEqual(['ta.sma']);
  });
});
