// Ported from DegenView src/pine/syntax/token.rs and src/pine/compiler/mod.rs (GPL-3.0-only).
// Script text, source positions and diagnostics as the Pine engine reports them.
import { z } from 'zod';

/**
 * The longest script the engine reads: DegenView's `Limits::source_characters` (a runaway-input
 * guard, not a Pine rule). Counted here in UTF-16 code units, the JS string length.
 */
export const MAX_SOURCE_LENGTH = 500_000;

/** A script's (or a library's) Pine source text. */
export const PineSource = z.string().max(MAX_SOURCE_LENGTH);
export type PineSource = z.infer<typeof PineSource>;

/**
 * A library import path, `user/Name/version`, as `import` reads it (`compiler::scan_imports`):
 * three non-empty parts without white space, the last one digits only.
 */
export const LibraryPath = z.string().regex(/^[^/\s]+\/[^/\s]+\/\d+$/, 'not a library path');
export type LibraryPath = z.infer<typeof LibraryPath>;

/**
 * A point in the source (`SourcePosition`). The compiler folds every CRLF into one LF before it
 * reads the text, so an offset is one short per CRLF before it in text that still has them.
 */
export const SourcePosition = z.object({
  /** `SourcePosition::line`, 1-based. */
  line: z.int().min(0),
  /** `SourcePosition::column`, 1-based. */
  column: z.int().min(0),
  /** `SourcePosition::offset`: UTF-16 code units from the start, which equal JS string indexes. */
  offset: z.int().min(0),
});
export type SourcePosition = z.infer<typeof SourcePosition>;

/** A span of source (`SourceRange`), end exclusive. */
export const SourceRange = z.object({
  /** `SourceRange::start`. */
  start: SourcePosition,
  /** `SourceRange::end`. */
  end: SourcePosition,
});
export type SourceRange = z.infer<typeof SourceRange>;

/** `DiagnosticSeverity`. A script with an `error` does not run; warnings never stop it. */
export const DIAGNOSTIC_SEVERITIES = ['error', 'warning'] as const;
export const DiagnosticSeverity = z.enum(DIAGNOSTIC_SEVERITIES);
export type DiagnosticSeverity = z.infer<typeof DiagnosticSeverity>;

/** `DiagnosticCategory`: which stage found the problem. */
export const DIAGNOSTIC_CATEGORIES = [
  'lexical',
  'syntax',
  'semantic',
  'unsupported',
  'resource',
  'runtime',
  'cancellation',
] as const;
export const DiagnosticCategory = z.enum(DIAGNOSTIC_CATEGORIES);
export type DiagnosticCategory = z.infer<typeof DiagnosticCategory>;

/**
 * A compile or run-time problem (`Diagnostic`, which DegenView already serialises in this shape).
 * Its `message` is written for the person editing the script.
 */
export const Diagnostic = z.object({
  /** `Diagnostic::code`: `PINE<n>` for the engine's own, `CE<n>` where TradingView has a code. */
  code: z.string().regex(/^[A-Z]+\d+$/, 'not a diagnostic code'),
  /** `Diagnostic::severity`. */
  severity: DiagnosticSeverity,
  /** `Diagnostic::category`. */
  category: DiagnosticCategory,
  /** `Diagnostic::message`. */
  message: z.string(),
  /** `Diagnostic::range`: where in the script (or library) source the problem is. */
  range: SourceRange,
});
export type Diagnostic = z.infer<typeof Diagnostic>;
