// Ported from DegenView src/pine_studio/editor/syntax/mod.rs (GPL-3.0-only).
import type { Diagnostic as CmDiagnostic } from '@codemirror/lint';
import type { Diagnostic as PineDiagnostic } from '@md/protocol/pine';

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Where the carriage return of each CRLF sits in the text the compiler reads. The compiler folds
 * every CRLF into one line feed before it lexes (`normalize_line_endings`), so its offsets are one
 * short for each CRLF before them; a lone CR or a Unicode line separator becomes one line feed and
 * shifts nothing.
 */
function foldedCarriageReturns(source: string): number[] {
  const folded: number[] = [];
  for (let at = source.indexOf('\r\n'); at !== -1; at = source.indexOf('\r\n', at + 2)) {
    folded.push(at - folded.length);
  }
  return folded;
}

/** The index in `source` of `offset` in the compiler's text (`compiled_utf16_to_char_index`). */
function sourceIndex(folded: readonly number[], offset: number): number {
  let before = 0;
  while (before < folded.length && (folded[before] ?? offset) < offset) before += 1;
  return offset + before;
}

/**
 * Maps Pine engine diagnostics to CodeMirror lint diagnostics. Ranges index `source` as given,
 * CRLF line endings included, and are clamped to `[0, source.length]`.
 */
export function toLintDiagnostics(
  source: string,
  diagnostics: readonly PineDiagnostic[],
): CmDiagnostic[] {
  const max = source.length;
  const folded = foldedCarriageReturns(source);
  return diagnostics.map((diagnostic) => {
    const from = clamp(sourceIndex(folded, diagnostic.range.start.offset), 0, max);
    const to = clamp(sourceIndex(folded, diagnostic.range.end.offset), from, max);
    return {
      from,
      to,
      severity: diagnostic.severity,
      message: diagnostic.message,
      source: diagnostic.code,
    };
  });
}
