// Typed error values for the Pine editor. Code decides on `kind`, never on message text; every
// `message` is written for the person using the editor.
import type { Diagnostic, RunFailureCode } from '@md/protocol/pine';
import { ApiFailure } from '../../api/client.ts';
import { describeError, en, type Messages } from '../../i18n/index.ts';

export const PINE_EDITOR_ERROR_KINDS = [
  'conflict',
  'not_found',
  'invalid',
  'offline',
  'storage',
  'server',
  'library_refused',
  'no_chart',
  'candles_failed',
  'compile',
  'runtime',
  'deadline',
  'trap',
  'data',
  'engine',
] as const;

export type PineEditorErrorKind = (typeof PINE_EDITOR_ERROR_KINDS)[number];

/** A structured failure in the Pine editor, always carrying a closed `kind` and user-facing text. */
export interface PineEditorError {
  readonly kind: PineEditorErrorKind;
  readonly message: string;
  readonly diagnostic?: Diagnostic;
}

/** Classifies a failed script save (`PATCH /scripts/:id`) while keeping the draft intact. */
export function classifySaveError(error: unknown, m: Messages = en): PineEditorError {
  const e = m.pineEditor.errors;
  if (error instanceof ApiFailure) {
    if (error.kind === 'network') {
      return { kind: 'offline', message: e.saveOffline };
    }
    if (error.kind === 'problem') {
      switch (error.code) {
        case 'revision_conflict':
          return { kind: 'conflict', message: e.saveConflict };
        case 'not_found':
          return { kind: 'not_found', message: e.saveDeleted };
        case 'invalid_request':
          return { kind: 'invalid', message: e.saveRejected };
        case 'payload_too_large':
          return { kind: 'invalid', message: e.saveTooLarge };
        case 'storage_unavailable':
          return { kind: 'storage', message: e.saveStorage };
        default:
          return { kind: 'server', message: describeError(error, m) };
      }
    }
    return { kind: 'server', message: describeError(error, m) };
  }
  return { kind: 'server', message: e.saveFallback };
}

/** Classifies a script library operation failure (list, open, create, rename, duplicate, delete). */
export function classifyLibraryError(
  error: unknown,
  action: string,
  m: Messages = en,
): PineEditorError {
  const e = m.pineEditor.errors;
  if (error instanceof ApiFailure) {
    if (error.kind === 'network') {
      return { kind: 'offline', message: e.libraryOffline(action) };
    }
    if (error.kind === 'problem') {
      switch (error.code) {
        case 'not_found':
          return { kind: 'not_found', message: e.libraryNotFound };
        case 'revision_conflict':
          return { kind: 'conflict', message: e.libraryConflict };
        case 'invalid_request':
          return { kind: 'invalid', message: e.libraryInvalid(action) };
        case 'storage_unavailable':
          return { kind: 'storage', message: e.libraryStorage(action) };
        default:
          return { kind: 'server', message: describeError(error, m) };
      }
    }
    return { kind: 'server', message: describeError(error, m) };
  }
  return { kind: 'server', message: e.libraryFallback(action) };
}

/** Classifies a candle fetch failure when preparing a strategy report run. */
export function classifyCandlesError(error: unknown, m: Messages = en): PineEditorError {
  const e = m.pineEditor.errors;
  if (error instanceof ApiFailure) {
    if (error.kind === 'network') {
      return { kind: 'offline', message: e.candlesOffline };
    }
    if (error.kind === 'problem') {
      switch (error.code) {
        case 'unknown_market':
          return { kind: 'candles_failed', message: e.candlesUnknownMarket };
        case 'unsupported_timeframe':
          return { kind: 'candles_failed', message: e.candlesUnsupportedTimeframe };
        case 'provider_missing_key':
          return { kind: 'candles_failed', message: e.candlesMissingKey };
        default:
          return { kind: 'candles_failed', message: describeError(error, m) };
      }
    }
  }
  return { kind: 'candles_failed', message: e.candlesFallback };
}

/** Classifies a `PineEngine.run` failure code into a typed editor error and synthetic diagnostic. */
export function classifyRunFailure(code: RunFailureCode, m: Messages = en): PineEditorError {
  const message = m.pineEditor.errors.runFailure[code];
  const zeroRange = {
    start: { line: 1, column: 1, offset: 0 },
    end: { line: 1, column: 1, offset: 0 },
  };
  switch (code) {
    case 'deadline':
      return {
        kind: 'deadline',
        message,
        diagnostic: {
          code: 'PINE8007',
          severity: 'error',
          category: 'cancellation',
          message,
          range: zeroRange,
        },
      };
    case 'trap':
      return {
        kind: 'trap',
        message,
        diagnostic: {
          code: 'PINE5103',
          severity: 'error',
          category: 'runtime',
          message,
          range: zeroRange,
        },
      };
    case 'data-exhausted':
      return {
        kind: 'data',
        message,
        diagnostic: {
          code: 'PINE5101',
          severity: 'error',
          category: 'runtime',
          message,
          range: zeroRange,
        },
      };
    case 'compile':
      return {
        kind: 'compile',
        message,
        diagnostic: {
          code: 'PINE3001',
          severity: 'error',
          category: 'syntax',
          message,
          range: zeroRange,
        },
      };
  }
}
