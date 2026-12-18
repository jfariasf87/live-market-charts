// Ported from DegenView src/pine_studio/editor/syntax/tests.rs (GPL-3.0-only).
import type { BuiltinCatalog } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { classify, type SyntaxRole } from './index.ts';

const TEST_CATALOG: BuiltinCatalog = {
  functions: [
    'array.from',
    'color.new',
    'color.rgb',
    'indicator',
    'input.int',
    'label.new',
    'math.max',
    'na',
    'plot',
    'ta.ema',
    'ta.sma',
  ],
  variables: ['bar_index', 'barstate.isconfirmed', 'barstate.isfirst', 'close', 'high', 'hl2'],
  constants: ['color.blue', 'color.red', 'display.none', 'shape.circle'],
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
    'matrix',
    'object',
    'string',
    'table',
  ],
  namespaces: [
    { name: 'array', members: ['from', 'get', 'push'] },
    { name: 'color', members: ['new', 'rgb'] },
    { name: 'input', members: ['int'] },
    { name: 'label', members: ['new'] },
    { name: 'math', members: ['max'] },
    { name: 'ta', members: ['ema', 'sma'] },
  ],
};

type Found = [string, SyntaxRole][];

function lexical(source: string): Found {
  return classify(source, TEST_CATALOG).map((s) => [source.slice(s.from, s.to), s.role]);
}

function has(found: Found, text: string, role: SyntaxRole): boolean {
  return found.some(([t, r]) => t === text && r === role);
}

function rolesOfText(found: Found, text: string): SyntaxRole[] {
  return found.filter(([t]) => t === text).map(([, role]) => role);
}

function isValidUtf16Boundary(source: string, index: number): boolean {
  if (index <= 0 || index >= source.length) return true;
  const prev = source.charCodeAt(index - 1);
  const curr = source.charCodeAt(index);
  return !(prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff);
}

describe('roles (ported from DegenView pine_studio/editor/syntax/tests.rs)', () => {
  it('builtins_are_matched_as_whole_chains', () => {
    const source =
      '//@version=6\nindicator("x", overlay=true)\nlen = 14\nx = ta.sma(close, len)\nplot(x, color=color.red)\nif barstate.isfirst\n    na\n';
    const f = lexical(source);
    expect(has(f, '//@version=6', 'directive')).toBe(true);
    expect(has(f, 'indicator', 'builtin_function')).toBe(true);
    expect(has(f, '"x"', 'string')).toBe(true);
    expect(has(f, 'true', 'literal')).toBe(true);
    expect(has(f, '14', 'number')).toBe(true);
    expect(has(f, 'ta', 'namespace')).toBe(true);
    expect(has(f, 'sma', 'builtin_function')).toBe(true);
    expect(has(f, 'close', 'builtin_variable')).toBe(true);
    expect(has(f, 'red', 'builtin_constant')).toBe(true);
    expect(has(f, 'if', 'control_keyword')).toBe(true);
    expect(has(f, 'isfirst', 'builtin_variable')).toBe(true);
    expect(has(f, 'na', 'literal')).toBe(true);
    // A named argument of a builtin is not the script's name.
    expect(rolesOfText(f, 'overlay')).toEqual([]);
  });

  it('without_a_table_declared_names_are_still_the_script_s', () => {
    const f = lexical('close = 1\nplot(close)\nmy(a) =>\n    a\nmy(2)\n');
    expect(rolesOfText(f, 'close')).toEqual(['user_variable', 'user_variable']);
    expect(rolesOfText(f, 'my')).toEqual(['user_function', 'user_function']);
    // The lexical pass cannot place a parameter.
    expect(rolesOfText(f, 'a')).toEqual([]);
  });

  it('user_declarations_shadow_builtins', () => {
    const f = lexical('close = 1\nplot(close)\nmy(a) =>\n    a\nmy(2)\n');
    expect(rolesOfText(f, 'close')).toEqual(['user_variable', 'user_variable']);
    expect(has(f, 'close', 'builtin_variable')).toBe(false);
  });

  it('types_colour_literals_and_operators', () => {
    const f = lexical('var float x = na\ny = #FF8800 + 1\n');
    expect(has(f, 'var', 'keyword')).toBe(true);
    expect(has(f, 'float', 'type')).toBe(true);
    expect(has(f, '#FF8800', 'color_literal')).toBe(true);
    expect(has(f, '+', 'operator')).toBe(true);
    expect(has(f, '=', 'operator')).toBe(true);
    expect(has(f, 'na', 'literal')).toBe(true);
  });

  it('declaration_keywords_and_control_flow_are_apart', () => {
    const f1 = lexical(
      'var a = 1\nif a > 0\n    a := 2\nelse\n    a := 3\nwhile a < 9\n    a += 1\n',
    );
    expect(has(f1, 'var', 'keyword')).toBe(true);
    for (const word of ['if', 'else', 'while']) {
      expect(has(f1, word, 'control_keyword'), word).toBe(true);
    }
    const f2 = lexical(
      'import user/lib/1 as helper\nmethod m(float x) =>\n    x\ntype Point\n    float x\n',
    );
    for (const word of ['import', 'as', 'method', 'type']) {
      expect(has(f2, word, 'keyword'), word).toBe(true);
    }
  });

  it('punctuation_has_a_role', () => {
    const f = lexical('x = array.from(1, 2)\ny = x.get(0)\nz = x[0]\n');
    expect(has(f, '(', 'punctuation')).toBe(true);
    expect(has(f, ')', 'punctuation')).toBe(true);
    expect(has(f, ',', 'punctuation')).toBe(true);
    expect(has(f, '[', 'punctuation')).toBe(true);
    expect(has(f, ']', 'punctuation')).toBe(true);
    expect(has(f, '.', 'punctuation')).toBe(true);
  });

  it('escapes_are_cut_out_of_strings', () => {
    const source = 'x = "a\\nb \\"q\\" c"\n';
    const f = lexical(source);
    expect(has(f, '\\n', 'escape')).toBe(true);
    expect(f.filter(([, r]) => r === 'escape')).toHaveLength(3);
    const rebuilt = f
      .filter(([, r]) => r === 'string' || r === 'escape')
      .map(([t]) => t)
      .join('');
    expect(rebuilt).toBe('"a\\nb \\"q\\" c"');
    // A trailing lone backslash and a multibyte character after one do not break the cut.
    expect(() => lexical('x = "a\\"\n')).not.toThrow();
    const f2 = lexical('x = "é\\é"\n');
    expect(has(f2, '\\é', 'escape')).toBe(true);
  });

  it('comments_directives_and_strings_do_not_mix', () => {
    const source = 'a = 1 // trailing\nb = "http://x" // real\n//@version=6 // note\n';
    const f = lexical(source);
    const comments = f.filter(([, r]) => r === 'comment').map(([t]) => t);
    expect(comments).toEqual(['// trailing', '// real', ' // note']);
    expect(has(f, '"http://x"', 'string')).toBe(true);
    expect(has(f, '//@version=6', 'directive')).toBe(true);
  });

  it('multibyte_text_keeps_offsets_aligned', () => {
    const source = '// 日本語 ✓\nlabel = "héllo"\nlabel2 = 1\nplot(1)\n';
    const f = lexical(source);
    expect(has(f, '// 日本語 ✓', 'comment')).toBe(true);
    expect(has(f, '"héllo"', 'string')).toBe(true);
    expect(has(f, 'label2', 'user_variable')).toBe(true);
    expect(has(f, 'plot', 'builtin_function')).toBe(true);
    // Names after astral characters are still found at the right UTF-16 offsets.
    const f2 = lexical('a = "😀😀"\nbb = 2\nplot(bb)\n');
    expect(rolesOfText(f2, 'bb')).toEqual(['user_variable', 'user_variable']);
  });

  it('crlf_sources_classify_like_lf', () => {
    const lf = 'x = 1\nplot(x)\n// c\n';
    const crlf = lf.replaceAll('\n', '\r\n');
    const normalize = (found: Found): Found =>
      found.map(([text, role]) => [text.replace(/\r$/, ''), role]);
    expect(normalize(lexical(lf))).toEqual(normalize(lexical(crlf)));
  });

  it('half_typed_code_still_classifies', () => {
    for (const source of [
      'x = ta.sma(close,',
      'f(a, b =>\n    a',
      'if\n',
      'x = "unterminated\nplot(x)',
      'type\n',
    ]) {
      const spans = classify(source, TEST_CATALOG);
      let end = 0;
      for (const span of spans) {
        expect(span.from).toBeGreaterThanOrEqual(end);
        expect(span.to).toBeLessThanOrEqual(source.length);
        expect(isValidUtf16Boundary(source, span.from)).toBe(true);
        expect(isValidUtf16Boundary(source, span.to)).toBe(true);
        end = span.to;
      }
    }
  });
});

describe('roles extra lexical and UTF-16 checks', () => {
  it('classifies loop variables, user functions, qualifiers, and na() calls', () => {
    const source = 'series float v = na(close)\nfor i = 0 to 3\n    v += i\n';
    const f = lexical(source);
    expect(has(f, 'series', 'type')).toBe(true);
    expect(has(f, 'float', 'type')).toBe(true);
    expect(has(f, 'na', 'builtin_function')).toBe(true);
    expect(has(f, 'i', 'user_variable')).toBe(true);
    expect(has(f, 'to', 'control_keyword')).toBe(true);
  });

  it('keeps UTF-16 spans exact after emoji in a string and CRLF', () => {
    const source = 'msg = "😀🚀"\r\nval = ta.sma(close, 14)\r\n';
    const spans = classify(source, TEST_CATALOG);
    const sma = spans.find((s) => source.slice(s.from, s.to) === 'sma');
    expect(sma).toEqual({
      from: source.indexOf('sma'),
      to: source.indexOf('sma') + 3,
      role: 'builtin_function',
    });
  });
});
