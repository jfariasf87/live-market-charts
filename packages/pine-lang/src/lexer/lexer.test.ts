// Ported from DegenView src/pine/syntax/lexer.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { lex, type Token, type TokenKind, tokenize } from './index.ts';

function kinds(source: string): TokenKind[] {
  return lex(source).tokens.map((token) => token.kind);
}

function numberTokens(source: string): [number, boolean, bigint | null][] {
  return lex(source)
    .tokens.filter((token): token is Extract<Token, { kind: 'number' }> => token.kind === 'number')
    .map((token) => [token.value, token.isInteger, token.int]);
}

function positionOf(source: string, find: (token: Token) => boolean) {
  const found = lex(source).tokens.find(find);
  expect(found).toBeDefined();
  if (found === undefined) {
    throw new Error('token not found');
  }
  return found.range.start;
}

describe('lexer (ported from DegenView lexer.rs)', () => {
  it('lexes_literals_keywords_and_operators', () => {
    const result = lex(
      'var int count = 12\nfloat ratio = .5e+2\nready := true and not false\n#12aBcD #01020304\nf => f ** 2',
    );
    expect(result.diagnostics).toEqual([]);
    expect(
      result.tokens.some(
        (token) =>
          token.kind === 'number' &&
          token.value === 12 &&
          token.isInteger === true &&
          token.int === 12n,
      ),
    ).toBe(true);
    expect(
      result.tokens.some(
        (token) =>
          token.kind === 'number' &&
          token.value === 50 &&
          token.isInteger === false &&
          token.int === null,
      ),
    ).toBe(true);
    expect(
      result.tokens.some((token) => token.kind === 'color' && token.value === 0x12ab_cdff),
    ).toBe(true);
    expect(
      result.tokens.some((token) => token.kind === 'color' && token.value === 0x0102_0304),
    ).toBe(true);
    expect(result.tokens.some((token) => token.kind === 'arrow')).toBe(true);
    expect(result.tokens.some((token) => token.kind === 'power')).toBe(true);
  });

  it('emits_indentation_and_closes_it_at_eof', () => {
    const tokens = lex('if true\n    x = 1\n    if x\n        y = 2\nz = 3').tokens;
    expect(
      tokens.map((token) => {
        if (token.kind === 'identifier') return { kind: token.kind, value: token.value };
        if (token.kind === 'bool') return { kind: token.kind, value: token.value };
        if (token.kind === 'number') {
          return {
            kind: token.kind,
            value: token.value,
            isInteger: token.isInteger,
            int: token.int,
          };
        }
        return { kind: token.kind };
      }),
    ).toEqual([
      { kind: 'if' },
      { kind: 'bool', value: true },
      { kind: 'newline' },
      { kind: 'indent' },
      { kind: 'identifier', value: 'x' },
      { kind: 'assign' },
      { kind: 'number', value: 1, isInteger: true, int: 1n },
      { kind: 'newline' },
      { kind: 'if' },
      { kind: 'identifier', value: 'x' },
      { kind: 'newline' },
      { kind: 'indent' },
      { kind: 'identifier', value: 'y' },
      { kind: 'assign' },
      { kind: 'number', value: 2, isInteger: true, int: 2n },
      { kind: 'newline' },
      { kind: 'dedent' },
      { kind: 'dedent' },
      { kind: 'identifier', value: 'z' },
      { kind: 'assign' },
      { kind: 'number', value: 3, isInteger: true, int: 3n },
      { kind: 'newline' },
      { kind: 'eof' },
    ]);
  });

  it('ignores_blank_and_comment_only_lines', () => {
    const result = lex('x = 1\n\n    // ignored\ny = 2 // trailing');
    expect(result.diagnostics).toEqual([]);
    expect(result.tokens.filter((token) => token.kind === 'newline')).toHaveLength(2);
    expect(result.tokens.some((token) => token.kind === 'slash')).toBe(false);
  });

  it('joins_operator_bracket_and_wrapped_continuations', () => {
    for (const source of ['x =\n    1', 'x = (\n    1 +\n    2\n)', 'x = 1\n  + 2']) {
      const result = lex(source);
      expect(result.diagnostics, source).toEqual([]);
      expect(
        result.tokens.filter((token) => token.kind === 'newline'),
        source,
      ).toHaveLength(1);
      expect(
        result.tokens.some((token) => token.kind === 'indent' || token.kind === 'dedent'),
        source,
      ).toBe(false);
    }
  });

  it('reports_invalid_indentation_on_first_logical_line', () => {
    const result = lex('  x = 1');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('PINE1002');
    expect(result.diagnostics[0]?.range).toEqual({
      start: { line: 1, column: 1, offset: 0 },
      end: { line: 1, column: 3, offset: 2 },
    });
    expect(result.tokens.some((token) => token.kind === 'indent')).toBe(true);
  });

  it('lexes_both_string_quotes_and_escape_rules', () => {
    const result = lex('a = "line\\nnext"\nb = \'it\\\'s\'\nc = "open');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('PINE1003');
    const strings = result.tokens
      .filter((token): token is Extract<Token, { kind: 'string' }> => token.kind === 'string')
      .map((token) => token.value);
    expect(strings).toEqual(['line\nnext', "it's", 'open']);
  });

  it('reports_bad_colors_and_unexpected_characters', () => {
    const result = lex('#12345 @');
    expect(result.diagnostics.map((d) => d.code)).toEqual(['PINE1004', 'PINE1001']);
    expect(result.tokens.some((token) => token.kind === 'color')).toBe(false);
  });

  it('ranges_use_character_columns_and_utf16_offsets', () => {
    const result = lex('@😀x\ny');
    const x = result.tokens.find((token) => token.kind === 'identifier' && token.value === 'x');
    const y = result.tokens.find((token) => token.kind === 'identifier' && token.value === 'y');
    expect(x?.range.start).toEqual({ line: 1, column: 3, offset: 3 });
    expect(y?.range.start).toEqual({ line: 2, column: 1, offset: 5 });
    expect(result.tokens[result.tokens.length - 1]?.range.start.offset).toBe(6);
  });

  it('enforces_source_and_token_limits_with_terminating_eof', () => {
    const sourceLimited = lex('abc', { sourceCharacters: 2 });
    expect(sourceLimited.tokens).toHaveLength(1);
    expect(sourceLimited.tokens[0]?.kind).toBe('eof');
    expect(sourceLimited.diagnostics[0]?.code).toBe('PINE8001');

    const tokenLimited = lex('a b c', { tokens: 2 });
    expect(tokenLimited.diagnostics[0]?.code).toBe('PINE8002');
    expect(tokenLimited.tokens[tokenLimited.tokens.length - 1]?.kind).toBe('eof');
  });

  it('keeps_an_integer_literal_exact_beyond_two_to_the_53', () => {
    const result = lex('a = 9007199254740993\nb = 9223372036854775807\n');
    expect(result.diagnostics).toEqual([]);
    const ints = numberTokens('9007199254740993 9223372036854775807').map(([, , int]) => int);
    expect(ints).toEqual([9_007_199_254_740_993n, 9_223_372_036_854_775_807n]);
  });

  it('an_integer_past_i64_has_no_exact_value', () => {
    expect(
      numberTokens('9223372036854775808').map(([, isInteger, int]) => [isInteger, int]),
    ).toEqual([[true, null]]);
  });

  it('floats_and_exponents_are_not_integers', () => {
    for (const source of ['1.5', '1e3', '1.5e-3', '.5e+2']) {
      const numbers = numberTokens(source);
      expect(numbers, source).toHaveLength(1);
      expect(numbers[0]?.[1], source).toBe(false);
      expect(numbers[0]?.[2], source).toBeNull();
    }
    expect(numberTokens('1e3')[0]?.[0]).toBe(1000);
  });

  it('reports_a_malformed_number_instead_of_zero', () => {
    for (const source of ['x = 1e\n', 'x = 1e+\n', 'x = 2.5E-\n', 'x = 1e999\n']) {
      const result = lex(source);
      expect(
        result.diagnostics.map((d) => d.code),
        source,
      ).toEqual(['PINE1005']);
    }
  });

  it('a_token_after_a_multiline_string_is_on_its_physical_line', () => {
    const source = 's = "a\nb" + c\n';
    const plus = positionOf(source, (token) => token.kind === 'plus');
    expect([plus.line, plus.column]).toEqual([2, 4]);
    expect(plus.offset).toBe(10);
    const c = positionOf(source, (token) => token.kind === 'identifier' && token.value === 'c');
    expect([c.line, c.column]).toEqual([2, 6]);
  });

  it('a_string_spanning_three_lines_ends_where_it_closes', () => {
    const source = 't = "a\n\nb" // end\nu = 1\n';
    const result = lex(source);
    const str = result.tokens.find((token) => token.kind === 'string');
    expect(str).toBeDefined();
    expect([str?.range.start.line, str?.range.start.column]).toEqual([1, 5]);
    expect([str?.range.end.line, str?.range.end.column]).toEqual([3, 3]);
    const u = positionOf(source, (token) => token.kind === 'identifier' && token.value === 'u');
    expect([u.line, u.column]).toEqual([4, 1]);
  });

  it('multiline_columns_count_characters_and_offsets_count_utf16_units', () => {
    const source = '𝄞 = "𝄞\n𝄞" + c\n';
    const plus = positionOf(source, (token) => token.kind === 'plus');
    expect([plus.line, plus.column]).toEqual([2, 4]);
    const expected = source.indexOf('+');
    expect(plus.offset).toBe(expected);
  });

  it('eof_after_a_multiline_string_is_on_the_last_physical_line', () => {
    const result = lex('s = "a\nbcd"');
    const eof = result.tokens[result.tokens.length - 1]?.range.start;
    expect([eof?.line, eof?.column]).toEqual([2, 5]);
  });

  it('a_string_left_open_is_reported_on_the_line_it_starts_on', () => {
    const result = lex('s = "a\nx = 1\n');
    const diagnostic = result.diagnostics.find((d) => d.code === 'PINE1003');
    expect(diagnostic?.range.start.line).toBe(1);
  });
});

describe('lexer offsets and tokenize()', () => {
  it('keeps UTF-16 offsets accurate across CRLF line endings and blank CRLF lines', () => {
    const source = 'if true\r\n    x = 1\r\n\r\n    y = 2\r\nz = 3\r\n';
    const result = lex(source);
    expect(result.diagnostics).toEqual([]);
    for (const token of result.tokens) {
      if (token.kind === 'identifier') {
        expect(source.slice(token.range.start.offset, token.range.end.offset)).toBe(token.value);
      }
    }
    expect(kinds('x = 1\r\ny = 2')).toEqual(kinds('x = 1\ny = 2'));
  });

  it('keeps UTF-16 offsets accurate after emoji inside a string', () => {
    const source = 'label = "🚀🔥" + target\r\nplot(target)';
    const tokens = tokenize(source);
    const targetTokens = tokens.filter(
      (token): token is Extract<Token, { kind: 'identifier' }> =>
        token.kind === 'identifier' && token.value === 'target',
    );
    expect(targetTokens).toHaveLength(2);
    for (const tok of targetTokens) {
      expect(source.slice(tok.range.start.offset, tok.range.end.offset)).toBe('target');
    }
    expect(targetTokens[0]?.range.start.offset).toBe(source.indexOf('target'));
    expect(targetTokens[1]?.range.start.offset).toBe(source.lastIndexOf('target'));
  });
});
