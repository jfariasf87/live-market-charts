// Ported from DegenView src/pine_studio/drawer/problems/mod.rs (GPL-3.0-only).
// The one list of what is wrong with the script in the editor: compile diagnostics plus runtime
// failures from running the script, deduplicated and relocated when an offset sits outside the
// script's own text (for example inside an imported library).
import type { Diagnostic } from '@md/protocol/pine';
import { en, type Messages } from '../../i18n/en.ts';

/** Stable identity of a diagnostic for deduplication across runs. */
export function diagnosticKey(diagnostic: Diagnostic): string {
  const { start, end } = diagnostic.range;
  return `${diagnostic.code}|${diagnostic.severity}|${start.line}:${start.column}:${start.offset}-${end.line}:${end.column}:${end.offset}|${diagnostic.message}`;
}

/**
 * The runtime failures to show beside `compile`: what the chart/strategy run reported, then any
 * secondary run's failure, unless it is the same failure.
 *
 * Nothing is added while `compile` contains an error: any runtime failure then belongs to an
 * earlier text and says nothing about the text currently in the editor.
 */
export function runtimeProblems(
  compile: readonly Diagnostic[],
  chart: Diagnostic | null,
  profile: Diagnostic | null = null,
): Diagnostic[] {
  if (compile.some((diagnostic) => diagnostic.severity === 'error')) {
    return [];
  }
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const failure of [chart, profile]) {
    if (failure === null) continue;
    const key = diagnosticKey(failure);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(failure);
    }
  }
  return out;
}

/** The compile diagnostics, then the runtime failures. */
export function combinedProblems(
  compile: readonly Diagnostic[],
  runtime: readonly Diagnostic[],
): Diagnostic[] {
  return [...compile, ...runtime];
}

/** Error and warning counts for the problems list header and tab badge. */
export function countSeverities(problems: readonly Diagnostic[]): {
  readonly errors: number;
  readonly warnings: number;
} {
  let errors = 0;
  let warnings = 0;
  for (const problem of problems) {
    if (problem.severity === 'error') errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}

/**
 * Relocates any diagnostic whose offsets fall outside `source` (for example errors reported inside
 * an imported library whose offsets index the library text rather than the open script).
 */
export function relocateDiagnostics(
  source: string,
  diagnostics: readonly Diagnostic[],
): Diagnostic[] {
  const maxOffset = source.length;
  const lineCount = source.split('\n').length;
  return diagnostics.map((diagnostic) => {
    const { start, end } = diagnostic.range;
    const outOfBounds =
      start.offset > maxOffset ||
      end.offset > maxOffset ||
      start.line > lineCount ||
      end.line > lineCount;
    if (!outOfBounds) return diagnostic;
    return {
      ...diagnostic,
      range: {
        start: { line: 1, column: 1, offset: 0 },
        end: { line: 1, column: 1, offset: 0 },
      },
    };
  });
}

/**
 * Computes the clamped UTF-16 offset in `source` (LF-normalized) where choosing `diagnostic` moves
 * the editor cursor. Uses `range.start.offset` when in range and non-zero, otherwise resolves
 * 1-based `line` and `column`.
 */
export function diagnosticOffset(source: string, diagnostic: Diagnostic): number {
  const { line, column, offset } = diagnostic.range.start;
  if (offset > 0 && offset <= source.length) {
    return offset;
  }
  if (line <= 1) {
    return Math.min(Math.max(0, column > 0 ? column - 1 : offset), source.length);
  }
  let currentLine = 1;
  let lineStart = 0;
  for (let i = 0; i < source.length && currentLine < line; i += 1) {
    if (source.charCodeAt(i) === 10) {
      currentLine += 1;
      lineStart = i + 1;
    }
  }
  if (currentLine < line) return source.length;
  const nextNewline = source.indexOf('\n', lineStart);
  const lineEnd = nextNewline === -1 ? source.length : nextNewline;
  const colOffset = Math.max(0, column - 1);
  return Math.min(lineStart + colOffset, lineEnd);
}

/** Human-readable location tag for a diagnostic (`Line 4, Col 12`, or `Line 4`, or empty). */
export function formatDiagnosticLocation(diagnostic: Diagnostic, m: Messages = en): string {
  const { line, column } = diagnostic.range.start;
  if (line <= 0) return '';
  return column > 0
    ? m.pineEditor.problems.lineCol(line, column)
    : m.pineEditor.problems.lineOnly(line);
}
