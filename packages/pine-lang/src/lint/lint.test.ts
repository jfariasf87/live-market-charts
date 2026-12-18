// Ported from DegenView src/pine_studio/editor/syntax/tests.rs (GPL-3.0-only).
import type { Diagnostic as PineDiagnostic } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { toLintDiagnostics } from './index.ts';

function diag(
  overrides: Partial<PineDiagnostic> & { startOffset: number; endOffset: number },
): PineDiagnostic {
  return {
    code: overrides.code ?? 'PINE3053',
    severity: overrides.severity ?? 'error',
    category: overrides.category ?? 'semantic',
    message: overrides.message ?? 'Unknown function.',
    range: {
      start: { line: 1, column: 1, offset: overrides.startOffset },
      end: { line: 1, column: 1, offset: overrides.endOffset },
    },
  };
}

describe('toLintDiagnostics', () => {
  it('maps protocol errors and warnings to CodeMirror lint diagnostics', () => {
    const source = 'x = ta.smaa(close, 14)\ny = input.int(1, display=display.none)\n';
    const input: PineDiagnostic[] = [
      diag({
        code: 'PINE3053',
        severity: 'error',
        message: "Unknown function 'ta.smaa'. Did you mean 'ta.sma'?",
        startOffset: 4,
        endOffset: 11,
      }),
      diag({
        code: 'PINE7001',
        severity: 'warning',
        category: 'unsupported',
        message: 'display is ignored.',
        startOffset: 40,
        endOffset: 60,
      }),
    ];

    expect(toLintDiagnostics(source, input)).toEqual([
      {
        from: 4,
        to: 11,
        severity: 'error',
        message: "Unknown function 'ta.smaa'. Did you mean 'ta.sma'?",
        source: 'PINE3053',
      },
      {
        from: 40,
        to: 60,
        severity: 'warning',
        message: 'display is ignored.',
        source: 'PINE7001',
      },
    ]);
  });

  it('clamps out-of-bounds and inverted ranges to the document length', () => {
    const source = 'x = 1';
    const result = toLintDiagnostics(source, [
      diag({ startOffset: -5, endOffset: 2, message: 'negative start' }),
      diag({ startOffset: 2, endOffset: 999, message: 'past end' }),
      diag({ startOffset: 100, endOffset: 200, message: 'completely past end' }),
      diag({ startOffset: 4, endOffset: 1, message: 'inverted' }),
    ]);

    expect(result).toEqual([
      { from: 0, to: 2, severity: 'error', message: 'negative start', source: 'PINE3053' },
      { from: 2, to: 5, severity: 'error', message: 'past end', source: 'PINE3053' },
      { from: 5, to: 5, severity: 'error', message: 'completely past end', source: 'PINE3053' },
      { from: 4, to: 4, severity: 'error', message: 'inverted', source: 'PINE3053' },
    ]);
  });

  it('handles empty documents and preserves UTF-16 offsets after astral characters', () => {
    expect(toLintDiagnostics('', [diag({ startOffset: 0, endOffset: 10 })])).toEqual([
      { from: 0, to: 0, severity: 'error', message: 'Unknown function.', source: 'PINE3053' },
    ]);

    const source = 's = "😀🚀"\nplot(bad)';
    const badStart = source.indexOf('bad');
    const badEnd = badStart + 3;
    const mapped = toLintDiagnostics(source, [
      diag({ startOffset: badStart, endOffset: badEnd, message: 'Unknown identifier.' }),
    ]);
    expect(mapped[0]?.from).toBe(badStart);
    expect(mapped[0]?.to).toBe(badEnd);
    expect(source.slice(mapped[0]?.from ?? 0, mapped[0]?.to ?? 0)).toBe('bad');
  });
});

/** Where a diagnostic the compiler reports at `offset` starts in `source`. */
function startIn(source: string, offset: number): number | undefined {
  return toLintDiagnostics(source, [diag({ startOffset: offset, endOffset: offset })])[0]?.from;
}

describe('toLintDiagnostics with CRLF sources (ported from DegenView syntax/tests.rs)', () => {
  it('compiler_offsets_skip_the_carriage_return_of_a_crlf', () => {
    // The compiler sees "a\nb\nc"; the editor holds "a\r\nb\r\nc".
    const crlf = 'a\r\nb\r\nc';
    expect(startIn(crlf, 0)).toBe(0);
    expect(startIn(crlf, 2)).toBe(3);
    expect(startIn(crlf, 4)).toBe(6);
    // Without CRLF it is the plain conversion, astral characters counting two units (which, in
    // UTF-16 offsets, is no conversion at all).
    const plain = 'a😀b\nc';
    for (let offset = 0; offset <= 6; offset++) {
      expect(startIn(plain, offset)).toBe(offset);
    }
    // A lone CR was folded into a line feed by the compiler, one unit as it is here.
    expect(startIn('a\rb', 2)).toBe(2);
  });

  it('a_diagnostic_in_a_crlf_script_is_found_where_it_is', () => {
    const source = '//@version=6\r\nindicator("T")\r\n// a comment\r\n\r\n\r\nlog.hi("hiii")\r\n';
    // The engine is not part of this package: this is where the compiler reports PINE3051 (`log.hi`
    // is not a function), at the start of `log.hi` in the text with each CRLF folded.
    const compiled = source.replaceAll('\r\n', '\n');
    const offset = compiled.indexOf('log.hi');
    const [mapped] = toLintDiagnostics(source, [
      diag({ code: 'PINE3051', startOffset: offset, endOffset: offset + 'log.hi'.length }),
    ]);
    expect(source.slice(mapped?.from, mapped?.to)).toBe('log.hi');
    // The plain conversion lands in the line above, which is what clicking the problem did.
    expect(source.slice(offset).startsWith('log.hi')).toBe(false);
  });
});
