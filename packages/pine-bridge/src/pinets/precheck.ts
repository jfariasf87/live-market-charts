// Nesting pre-check run before compiling or instantiating a Pine script. Counts bracket depth
// (`(` and `[`) and per-statement operators (unary, binary and ternary) outside strings and
// comments, refusing pathological nesting before it can overflow V8's call stack in PineTS's
// transpiler or run: a chain of 6,000 unary minuses does.
import type { Diagnostic, SourcePosition, SourceRange } from '@md/protocol/pine';

/** Maximum allowed nesting depth of `(` and `[` tokens. */
export const MAX_BRACKET_DEPTH = 256;

/** Maximum allowed operators (unary, binary or ternary) within a single Pine statement. */
export const MAX_STATEMENT_OPERATORS = 512;

/** Diagnostic code emitted when a script exceeds the pre-check nesting limits. */
export const NESTING_DIAGNOSTIC_CODE = 'PINE8009';

/** Configurable limits for `checkNesting`. */
export interface NestingLimits {
  readonly maxBracketDepth?: number;
  readonly maxStatementOperators?: number;
}

/** Result of running `checkNesting` over a Pine source string. */
export type NestingCheckResult =
  | {
      readonly ok: true;
      readonly maxBracketDepth: number;
      readonly maxStatementOperators: number;
    }
  | {
      readonly ok: false;
      readonly kind: 'bracket_depth' | 'statement_operators';
      readonly limit: number;
      readonly actual: number;
      readonly diagnostic: Diagnostic;
    };

const MAX_MULTILINE_STRING_EXTRA_LINES = 8;

function isWordStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95) return true;
  if (code < 128) return false;
  return /\p{L}/u.test(ch);
}

function isWordPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95
  ) {
    return true;
  }
  if (code < 128) return false;
  return /[\p{L}\p{N}]/u.test(ch);
}

function isAsciiDigit(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isAsciiHex(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

/**
 * Finds the index just past the closing `quote` starting at `startIndex` (the character after the
 * opening quote). Matches DegenView's `join_multiline_strings`: a string may span up to 8 extra
 * lines if closed within that reach; otherwise it terminates at the end of the opening line so a
 * stray quote does not swallow the rest of the file.
 */
function findStringEnd(text: string, startIndex: number, quote: string): number {
  let i = startIndex;
  let extraLines = 0;
  let firstNewline = -1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      if (i + 1 < text.length && text[i + 1] !== '\n') {
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    if (ch === '\n') {
      if (firstNewline === -1) firstNewline = i;
      extraLines += 1;
      if (extraLines > MAX_MULTILINE_STRING_EXTRA_LINES) {
        return firstNewline;
      }
    }
    i += 1;
  }
  return firstNewline !== -1 ? firstNewline : text.length;
}

function makeRange(start: SourcePosition, end: SourcePosition): SourceRange {
  return { start, end };
}

/**
 * Scans Pine `source` outside strings and `//` comments and checks bracket nesting depth (`(` and
 * `[`) and binary/ternary operator count per statement.
 */
export function checkNesting(source: string, limits: NestingLimits = {}): NestingCheckResult {
  const maxBracketLimit = limits.maxBracketDepth ?? MAX_BRACKET_DEPTH;
  const maxOperatorLimit = limits.maxStatementOperators ?? MAX_STATEMENT_OPERATORS;

  // Fold CRLF/CR to LF to match Pine's compiler offsets.
  const text = source.includes('\r') ? source.replace(/\r\n?/g, '\n') : source;
  const len = text.length;

  let i = 0;
  let line = 1;
  let column = 1;

  let bracketDepth = 0;
  let maxBracketDepth = 0;
  let statementOperators = 0;
  let maxStatementOperators = 0;

  let lastWasContinuation = false;
  let atLineStart = true;

  const advance = (count: number): void => {
    for (let k = 0; k < count; k += 1) {
      if (text[i] === '\n') {
        line += 1;
        column = 1;
      } else {
        column += 1;
      }
      i += 1;
    }
  };

  const pos = (): SourcePosition => ({ line, column, offset: i });

  const recordOperator = (
    start: SourcePosition,
    end: SourcePosition,
  ): NestingCheckResult | null => {
    statementOperators += 1;
    if (statementOperators > maxStatementOperators) {
      maxStatementOperators = statementOperators;
    }
    if (statementOperators > maxOperatorLimit) {
      return {
        ok: false,
        kind: 'statement_operators',
        limit: maxOperatorLimit,
        actual: statementOperators,
        diagnostic: {
          code: NESTING_DIAGNOSTIC_CODE,
          severity: 'error',
          category: 'resource',
          message: `This statement has more than ${maxOperatorLimit} operators. Split it into smaller ones.`,
          range: makeRange(start, end),
        },
      };
    }
    return null;
  };

  while (i < len) {
    if (atLineStart) {
      let indentWidth = 0;
      while (i < len && (text[i] === ' ' || text[i] === '\t')) {
        indentWidth += text[i] === '\t' ? 4 : 1;
        advance(1);
      }
      if (i >= len) break;
      if (text[i] === '\n') {
        advance(1);
        continue;
      }
      if (text[i] === '/' && text[i + 1] === '/') {
        while (i < len && text[i] !== '\n') advance(1);
        if (i < len && text[i] === '\n') advance(1);
        continue;
      }
      // Non-empty, non-comment code line begins here.
      atLineStart = false;
      const isWrapped = indentWidth % 4 !== 0;
      if (bracketDepth === 0 && !lastWasContinuation && !isWrapped) {
        statementOperators = 0;
      }
    }

    const ch = text[i];
    if (ch === undefined) break;

    if (ch === '\n') {
      advance(1);
      atLineStart = true;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      advance(1);
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < len && text[i] !== '\n') advance(1);
      continue;
    }

    // String literals: `'...'` or `"..."`.
    if (ch === '"' || ch === "'") {
      const end = findStringEnd(text, i + 1, ch);
      advance(end - i);
      lastWasContinuation = false;
      continue;
    }

    // Hex color literal: `#RRGGBB` or `#RRGGBBAA`.
    if (ch === '#') {
      advance(1);
      let digits = 0;
      while (i < len && digits < 8 && isAsciiHex(text[i])) {
        advance(1);
        digits += 1;
      }
      lastWasContinuation = false;
      continue;
    }

    // Number literal (including scientific notation like `1e-5` so `-` is not read as an operator).
    if (isAsciiDigit(ch) || (ch === '.' && isAsciiDigit(text[i + 1]))) {
      let hasDot = ch === '.';
      advance(1);
      while (i < len) {
        const next = text[i];
        if (isAsciiDigit(next)) {
          advance(1);
        } else if (!hasDot && next === '.') {
          hasDot = true;
          advance(1);
        } else {
          break;
        }
      }
      if (text[i] === 'e' || text[i] === 'E') {
        advance(1);
        if (text[i] === '+' || text[i] === '-') advance(1);
        while (isAsciiDigit(text[i])) advance(1);
      }
      lastWasContinuation = false;
      continue;
    }

    // Identifiers and keywords (`and`, `or` are binary operators).
    if (isWordStart(ch)) {
      const start = pos();
      const wordStart = i;
      advance(1);
      while (i < len) {
        const next = text[i];
        if (next === undefined || !isWordPart(next)) break;
        advance(1);
      }
      const word = text.slice(wordStart, i);
      const end = pos();

      if (word === 'and' || word === 'or' || word === 'not') {
        const failed = recordOperator(start, end);
        if (failed !== null) return failed;
        lastWasContinuation = true;
      } else {
        lastWasContinuation = false;
      }
      continue;
    }

    // Brackets `(` and `[` increment nesting depth.
    if (ch === '(' || ch === '[') {
      const start = pos();
      advance(1);
      const end = pos();
      bracketDepth += 1;
      if (bracketDepth > maxBracketDepth) maxBracketDepth = bracketDepth;
      if (bracketDepth > maxBracketLimit) {
        return {
          ok: false,
          kind: 'bracket_depth',
          limit: maxBracketLimit,
          actual: bracketDepth,
          diagnostic: {
            code: NESTING_DIAGNOSTIC_CODE,
            severity: 'error',
            category: 'resource',
            message: `Expression nesting exceeds the maximum bracket depth of ${maxBracketLimit}.`,
            range: makeRange(start, end),
          },
        };
      }
      lastWasContinuation = false;
      continue;
    }

    if (ch === ')' || ch === ']') {
      advance(1);
      bracketDepth = Math.max(0, bracketDepth - 1);
      lastWasContinuation = false;
      continue;
    }

    // Two-character operators.
    const next = text[i + 1];
    if (next !== undefined) {
      const pair = ch + next;
      if (pair === '==' || pair === '!=' || pair === '<=' || pair === '>=' || pair === '**') {
        const start = pos();
        advance(2);
        const end = pos();
        const failed = recordOperator(start, end);
        if (failed !== null) return failed;
        lastWasContinuation = pair === '**';
        continue;
      }
      if (
        pair === ':=' ||
        pair === '+=' ||
        pair === '-=' ||
        pair === '*=' ||
        pair === '/=' ||
        pair === '%='
      ) {
        advance(2);
        lastWasContinuation = true;
        continue;
      }
      if (pair === '=>') {
        advance(2);
        lastWasContinuation = false;
        continue;
      }
    }

    // One-character operators.
    if (ch === '?') {
      const start = pos();
      advance(1);
      const end = pos();
      const failed = recordOperator(start, end);
      if (failed !== null) return failed;
      lastWasContinuation = true;
      continue;
    }

    if (ch === '+' || ch === '-') {
      const start = pos();
      advance(1);
      const end = pos();
      // A unary sign deepens the parse as a binary one does.
      const failed = recordOperator(start, end);
      if (failed !== null) return failed;
      lastWasContinuation = true;
      continue;
    }

    if (ch === '*' || ch === '/' || ch === '%' || ch === '<' || ch === '>') {
      const start = pos();
      advance(1);
      const end = pos();
      const failed = recordOperator(start, end);
      if (failed !== null) return failed;
      lastWasContinuation = ch === '*' || ch === '/' || ch === '%';
      continue;
    }

    if (ch === '=' || ch === ',' || ch === ':') {
      advance(1);
      lastWasContinuation = true;
      continue;
    }

    // `.` or any other punctuation.
    advance(1);
    lastWasContinuation = false;
  }

  return {
    ok: true,
    maxBracketDepth,
    maxStatementOperators,
  };
}
