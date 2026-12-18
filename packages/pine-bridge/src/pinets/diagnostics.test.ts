import { lex } from '@md/pine-lang/lexer';
import { Diagnostic, MAX_SOURCE_LENGTH, type SourceRange } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import {
  DIAGNOSTIC_CODES,
  ignoredActiveDiagnostic,
  KEPT_DIAGNOSTIC_CODES,
  LIBRARY_DIAGNOSTIC,
  NEW_DIAGNOSTIC_CODES,
  pinetsDiagnostic,
  sourceSizeDiagnostic,
  versionDiagnostic,
  ZERO_RANGE,
} from './diagnostics.ts';
import { thrownBy } from './test/compile/pinets.ts';

/** The first two lines every source below starts with: line 3 starts at offset 28. */
const HEAD = '//@version=6\nindicator("T")\n';

function point(line: number, column: number, offset: number): SourceRange {
  return { start: { line, column, offset }, end: { line, column, offset } };
}

function span(
  line: number,
  column: number,
  offset: number,
  endColumn: number,
  endOffset: number,
): SourceRange {
  return { start: { line, column, offset }, end: { line, column: endColumn, offset: endOffset } };
}

async function diagnose(
  source: string,
  libraries: Readonly<Record<string, string>> | null = {},
): Promise<Diagnostic> {
  const diagnostic = pinetsDiagnostic(await thrownBy(source, libraries), source);
  return Diagnostic.parse(diagnostic);
}

const LIBRARY = '//@version=6\nlibrary("L")\nexport f(x) => x * 2';

describe('versionDiagnostic (§4.b.1)', () => {
  it('asks for a version line when there is none', () => {
    expect(versionDiagnostic(null)).toEqual({
      code: 'PINE0001',
      severity: 'error',
      category: 'semantic',
      message: "Add //@version=6 as the script's first line: a script without it cannot run.",
      range: ZERO_RANGE,
    });
  });

  it('refuses versions other than 5 and 6, at the zero range', () => {
    expect(versionDiagnostic(4)).toEqual({
      code: 'PINE0002',
      severity: 'error',
      category: 'semantic',
      message: 'Pine Script version 4 is not supported: use version 5 or 6.',
      range: ZERO_RANGE,
    });
    expect(versionDiagnostic(7)?.message).toBe(
      'Pine Script version 7 is not supported: use version 5 or 6.',
    );
    expect(versionDiagnostic(5)).toBeNull();
    expect(versionDiagnostic(6)).toBeNull();
  });

  it('puts the zero range at line 1, column 1, offset 0', () => {
    expect(ZERO_RANGE).toEqual(point(1, 1, 0));
  });
});

describe('sourceSizeDiagnostic (§4.b.2)', () => {
  it("gives the lexer's PINE8001 past MAX_SOURCE_LENGTH UTF-16 code units, and nothing at it", () => {
    const longest = HEAD + 'x'.repeat(MAX_SOURCE_LENGTH - HEAD.length);
    expect(sourceSizeDiagnostic(longest)).toBeNull();
    const tooLong = `${longest}x`;
    const [lexers] = lex(tooLong).diagnostics;
    expect(lexers?.code).toBe('PINE8001');
    expect(sourceSizeDiagnostic(tooLong)).toEqual(lexers);
    expect(sourceSizeDiagnostic(tooLong)).toEqual({
      code: 'PINE8001',
      severity: 'error',
      category: 'resource',
      message: 'Source exceeds the 500000-character limit.',
      range: ZERO_RANGE,
    });
  });

  it('counts UTF-16 code units, which the lexer alone would not: 250,001 emoji are too long', () => {
    const emoji = '😀'.repeat(MAX_SOURCE_LENGTH / 2 + 1);
    expect(lex(emoji).diagnostics.some((d) => d.code === 'PINE8001')).toBe(false);
    expect(sourceSizeDiagnostic(emoji)?.code).toBe('PINE8001');
  });
});

describe('LIBRARY_DIAGNOSTIC (§4.b "Library")', () => {
  it("is DegenView's PINE3001 for a library run on its own", () => {
    expect(LIBRARY_DIAGNOSTIC).toEqual({
      code: 'PINE3001',
      severity: 'error',
      category: 'semantic',
      message: 'A library has nothing to run: add it to a script with import.',
      range: ZERO_RANGE,
    });
  });
});

describe('ignoredActiveDiagnostic (§4.c)', () => {
  it("is DegenView's PINE7001 warning, backticks included", () => {
    const range = span(4, 21, 65, 32, 76);
    expect(ignoredActiveDiagnostic('input.int', range)).toEqual({
      code: 'PINE7001',
      severity: 'warning',
      category: 'unsupported',
      message:
        'input.int(): `active` is ignored. Only inputs declared above it and constants can set it, so the input can always be edited.',
      range,
    });
  });
});

describe('the code list (§4.b step 4)', () => {
  it('keeps exactly these codes from DegenView and adds these', () => {
    expect(KEPT_DIAGNOSTIC_CODES).toEqual([
      'PINE0001',
      'PINE0002',
      'PINE1001',
      'PINE1002',
      'PINE1003',
      'PINE1004',
      'PINE1005',
      'PINE3001',
      'PINE3002',
      'PINE7001',
      'PINE8001',
      'PINE8002',
      'PINE8007',
      'PINE8009',
      'PINE9001',
    ]);
    expect(NEW_DIAGNOSTIC_CODES).toEqual([
      'PINE5001',
      'PINE5002',
      'PINE5003',
      'PINE5004',
      'PINE5005',
      'PINE5006',
      'PINE5007',
      'PINE5099',
      'PINE5101',
      'PINE5102',
      'PINE5103',
    ]);
    expect(DIAGNOSTIC_CODES).toEqual([...KEPT_DIAGNOSTIC_CODES, ...NEW_DIAGNOSTIC_CODES]);
  });
});

describe('pinetsDiagnostic: PineTS errors by the table of §4.b step 3', () => {
  it('ClosedWorldViolation, Undeclared identifier: PINE5003 at the identifier', async () => {
    expect(await diagnose(`${HEAD}plot(foo)`)).toEqual({
      code: 'PINE5003',
      severity: 'error',
      category: 'semantic',
      message: 'foo is not defined.',
      range: span(3, 6, 33, 9, 36),
    });
  });

  it('PINE5003 points at the first `foo` not after a dot', async () => {
    const source = `${HEAD}a = syminfo.foo\nplot(foo)`;
    expect((await diagnose(source)).range).toEqual(span(4, 6, 49, 9, 52));
  });

  it('PINE5003 has the zero range when no token names the identifier', () => {
    const thrown = Object.assign(new Error('Undeclared identifier "ghost"'), {
      name: 'ClosedWorldViolation',
    });
    const diagnostic = pinetsDiagnostic(thrown, `${HEAD}plot(close)`);
    expect(diagnostic.message).toBe('ghost is not defined.');
    expect(diagnostic.range).toEqual(ZERO_RANGE);
  });

  it('any other ClosedWorldViolation: PINE5004 with its text', async () => {
    expect(await diagnose(`${HEAD}x = close.constructor\nplot(close)`)).toEqual({
      code: 'PINE5004',
      severity: 'error',
      category: 'semantic',
      message:
        'This script uses something Pine does not allow: Access to reserved property "constructor" is not allowed',
      range: ZERO_RANGE,
    });
    expect((await diagnose(`${HEAD}x = this\nplot(close)`)).message).toBe(
      'This script uses something Pine does not allow: "this" is not available in Pine scripts',
    );
  });

  it('Unexpected token EOF: PINE5001, the worked example at 3:11, offset 43', async () => {
    expect(await diagnose('//@version=6\nindicator("Broken")\nplot(close')).toEqual({
      code: 'PINE5001',
      severity: 'error',
      category: 'syntax',
      message: 'The script ends before this statement is complete.',
      range: point(3, 11, 43),
    });
  });

  it('Unexpected token NEWLINE: PINE5001, an unexpected line break', async () => {
    expect(await diagnose(`${HEAD}if\n    x = 1\nplot(close)`)).toEqual({
      code: 'PINE5001',
      severity: 'error',
      category: 'syntax',
      message: 'Unexpected line break.',
      range: point(3, 3, 30),
    });
  });

  it('Unexpected token <T> <v>: PINE5001 naming the token', async () => {
    expect(await diagnose(`${HEAD}x = close )\nplot(x)`)).toEqual({
      code: 'PINE5001',
      severity: 'error',
      category: 'syntax',
      message: 'Unexpected “)”.',
      range: point(3, 12, 39),
    });
  });

  it('Unexpected token with a hint: the hint is a second sentence', async () => {
    expect(await diagnose(`${HEAD}x = close\n     )\nplot(x)`)).toEqual({
      code: 'PINE5001',
      severity: 'error',
      category: 'syntax',
      message:
        'Unexpected “)”. Line 4 is indented by 5 columns, which is not a multiple of four, so it continues line 3 (Pine line wrapping). A statement inside a local block must be indented by four spaces or one tab per level.',
      range: point(4, 6, 43),
    });
  });

  it('Expected …: PINE5001 with "but got" written "but found"', async () => {
    expect(await diagnose(`${HEAD}for i = 0 1\n    x = 1\nplot(close)`)).toEqual({
      code: 'PINE5001',
      severity: 'error',
      category: 'syntax',
      message: 'Expected KEYWORD but found NUMBER',
      range: point(3, 12, 39),
    });
  });

  it('Expected … without "but got" keeps its text (an import alias)', async () => {
    const diagnostic = await diagnose(`${HEAD}import me/L/1 as\nplot(close)`, {
      'me/L/1': LIBRARY,
    });
    expect(diagnostic.code).toBe('PINE5001');
    expect(diagnostic.message).toBe('Expected an alias after "as"');
    expect(diagnostic.range).toEqual(point(3, 1, 28));
  });

  it('Indentation error: PINE5002 with the hint as the message', async () => {
    expect(await diagnose(`${HEAD}if close > open\n        x = 1\nplot(close)`)).toEqual({
      code: 'PINE5002',
      severity: 'error',
      category: 'syntax',
      message:
        'Line is indented by 8 columns, but a local block must be indented by exactly one level (4 columns: four spaces or one tab) deeper than the enclosing block.',
      range: point(4, 9, 52),
    });
  });

  it('a hint with "indented by": PINE5002 (Unexpected indentation)', async () => {
    expect(await diagnose(`${HEAD}x = 1\n    y = 2\nplot(close)`)).toEqual({
      code: 'PINE5002',
      severity: 'error',
      category: 'syntax',
      message:
        "'y' is indented as a local block, but the previous statement does not open one. A line indented by a multiple of four columns starts a new statement; to wrap a long line, indent the continuation by a number of columns that is not a multiple of four.",
      range: point(4, 5, 38),
    });
  });

  it('Indentation error without a hint: PINE5002 with its text', () => {
    const diagnostic = pinetsDiagnostic(new Error('Indentation error somewhere'), HEAD);
    expect(diagnostic.code).toBe('PINE5002');
    expect(diagnostic.message).toBe('Indentation error somewhere');
    expect(diagnostic.range).toEqual(ZERO_RANGE);
  });

  it('Unterminated, Invalid color literal, Unexpected character: PINE5001, lexical', async () => {
    expect(await diagnose(`${HEAD}x = "abc\nplot(close)`)).toEqual({
      code: 'PINE5001',
      severity: 'error',
      category: 'lexical',
      message: 'Unterminated string',
      range: point(3, 5, 32),
    });
    expect(await diagnose(`${HEAD}x = #12\nplot(close)`)).toEqual({
      code: 'PINE5001',
      severity: 'error',
      category: 'lexical',
      message: "Invalid color literal '#12'",
      range: point(3, 5, 32),
    });
    expect(await diagnose(`${HEAD}x = 1 @ 2\nplot(close)`)).toEqual({
      code: 'PINE5001',
      severity: 'error',
      category: 'lexical',
      message: "Unexpected character '@'",
      range: point(3, 7, 34),
    });
  });

  it('a library the resolver does not have: PINE5005, with no position', async () => {
    expect(await diagnose(`${HEAD}import me/Nope/1 as n\nplot(n.f(close))`)).toEqual({
      code: 'PINE5005',
      severity: 'error',
      category: 'semantic',
      message: 'Import "me/Nope/1" could not be resolved: the import resolver returned no source',
      range: ZERO_RANGE,
    });
  });

  it('PINE5005 for every import and library problem PineTS names', async () => {
    const libraries = {
      'me/L/1': LIBRARY,
      'me/N/1': `${HEAD}plot(close)`,
      'me/C/1': '//@version=6\nlibrary("C")\nimport me/D/1 as d\nexport f(x) => d.g(x)',
      'me/D/1': '//@version=6\nlibrary("D")\nimport me/C/1 as c\nexport g(x) => c.f(x)',
      'me/U/1': '//@version=6\nlibrary("U")\nimport me/Missing/1 as m\nexport f(x) => m.g(x)',
    };
    const cases: [string, Record<string, string> | null, string, SourceRange][] = [
      [
        `${HEAD}import me/L/1 as l\nplot(close)`,
        null,
        'The script imports "me/L/1" but no import resolver is configured. Call pineTS.setImportResolver(...) with a resolver that returns the library sources.',
        ZERO_RANGE,
      ],
      [
        `${HEAD}import me/N/1 as n\nplot(close)`,
        libraries,
        '"me/N/1" is not a library: its source has no library() declaration',
        ZERO_RANGE,
      ],
      [
        `${HEAD}import me/C/1 as c\nplot(c.f(close))`,
        libraries,
        'Circular library import: me/C/1 -> me/D/1 -> me/C/1',
        ZERO_RANGE,
      ],
      [
        `${HEAD}import me/L/1 as l\nplot(l.nope(close))`,
        libraries,
        'Could not find function or function reference "l.nope": library "me/L/1" does not export it',
        ZERO_RANGE,
      ],
      [
        `${HEAD}import me/U/1 as u\nplot(u.f(close))`,
        libraries,
        'Library "me/U/1" uses m.g() from "me/Missing/1", which could not be resolved',
        ZERO_RANGE,
      ],
      [
        `${HEAD}import me/L/1 as l foo\nplot(close)`,
        libraries,
        "Unexpected token 'foo' in import statement",
        point(3, 1, 28),
      ],
    ];
    for (const [source, libs, message, range] of cases) {
      expect(await diagnose(source, libs)).toEqual({
        code: 'PINE5005',
        severity: 'error',
        category: 'semantic',
        message,
        range,
      });
    }
  });

  it('anything else: PINE5099 with its text', async () => {
    expect(await diagnose(`${HEAD}x = input.int(1.5)\nplot(close)`)).toEqual({
      code: 'PINE5099',
      severity: 'error',
      category: 'semantic',
      message:
        'Cannot call "input.int" with argument "defval"="1.5". An argument of "literal float" type was used but a "const int"  is expected.',
      range: point(3, 15, 42),
    });
    expect(await diagnose(`${HEAD}var = 1\nplot(close)`)).toEqual({
      code: 'PINE5099',
      severity: 'error',
      category: 'semantic',
      message: '"var" cannot be used as a variable or function name.',
      range: point(3, 1, 28),
    });
    expect((await diagnose(`${HEAD}x = [1,\n\n2]\nplot(close)`)).message).toBe(
      'Syntax error at input "["',
    );
  });

  it('PINE5099 adds a hint as a second sentence', () => {
    const diagnostic = pinetsDiagnostic(
      new Error('Failed to transpile Pine Script version 6: Odd thing at 3:2 - look here'),
      `${HEAD}abc`,
    );
    expect(diagnostic.code).toBe('PINE5099');
    expect(diagnostic.message).toBe('Odd thing. Look here.');
    expect(diagnostic.range).toEqual(point(3, 2, 29));
  });

  it('reads a thrown value that is not an Error by its text', () => {
    const diagnostic = pinetsDiagnostic('Expected X but got Y at 2:3', HEAD);
    expect(diagnostic.message).toBe('Expected X but found Y');
    expect(diagnostic.range).toEqual(point(2, 3, 15));
  });

  it('counts offsets over the raw text, CRLF line ends included', () => {
    const source = '//@version=6\r\nindicator("T")\r\nplot(close';
    const diagnostic = pinetsDiagnostic(new Error("Unexpected token EOF '' at 3:11"), source);
    expect(diagnostic.range).toEqual(point(3, 11, 40));
  });

  it('keeps an offset inside the source when PineTS names a point past its end', () => {
    const diagnostic = pinetsDiagnostic(new Error("Unexpected token EOF '' at 9:4"), 'ab\ncd');
    expect(diagnostic.range).toEqual(point(9, 4, 5));
  });
});
