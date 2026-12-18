// Ported from DegenView src/pine/syntax/lexer.rs (GPL-3.0-only).
import type { Diagnostic, SourcePosition, SourceRange } from '@md/protocol/pine';
import {
  DEFAULT_LEX_LIMITS,
  type LexLimits,
  type LexResult,
  type SimpleTokenKind,
  type Token,
  type TokenKind,
  type TypeKeywordName,
} from './types.ts';

const ZERO_RANGE: SourceRange = {
  start: { line: 1, column: 1, offset: 0 },
  end: { line: 1, column: 1, offset: 0 },
};

const MAX_COLOR_DIGITS = 8;
const MAX_EXTRA_MULTILINE_STRING_LINES = 8;
const I64_MAX = 9_223_372_036_854_775_807n;

const ALPHABETIC_RE = /^\p{Alphabetic}$/u;
const NUMERIC_RE = /^\p{Number}$/u;

function isAsciiDigit(ch: string | undefined): boolean {
  if (ch === undefined || ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isAsciiHexDigit(ch: string | undefined): boolean {
  if (ch === undefined || ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

function isAlphabetic(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (ch.length === 1 && code < 128) {
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  }
  return ALPHABETIC_RE.test(ch);
}

function isNumeric(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (ch.length === 1 && code < 128) {
    return code >= 48 && code <= 57;
  }
  return NUMERIC_RE.test(ch);
}

function errorDiagnostic(
  code: string,
  category: Diagnostic['category'],
  message: string,
  range: SourceRange,
): Diagnostic {
  return { code, severity: 'error', category, message, range };
}

interface PhysicalLine {
  readonly content: string;
  readonly terminator: string;
}

/**
 * The source split at each line feed, as `lexer.rs` splits it. A CRLF's carriage return is kept
 * apart rather than lexed: DegenView's compiler folds CRLF into LF before the lexer sees it, but
 * here the offsets must index the text as the editor holds it, so the line ends where its CR does
 * and the next line's offset still counts both characters.
 */
function splitPhysicalLines(source: string): PhysicalLine[] {
  const lines: PhysicalLine[] = [];
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) {
      if (i > start && source.charCodeAt(i - 1) === 13) {
        lines.push({ content: source.slice(start, i - 1), terminator: '\r\n' });
      } else {
        lines.push({ content: source.slice(start, i), terminator: '\n' });
      }
      start = i + 1;
    }
  }
  lines.push({ content: source.slice(start), terminator: '' });
  return lines;
}

function openQuoteAfter(line: string, initialOpen: string | null): string | null {
  let open = initialOpen;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (open !== null) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === open) {
        open = null;
      }
    } else if (ch === '"' || ch === "'") {
      open = ch;
    } else if (ch === '/' && line[i + 1] === '/') {
      break;
    }
  }
  return open;
}

interface LogicalLine {
  readonly text: string;
  readonly number: number;
  readonly terminatorLength: number;
}

function joinMultilineStrings(lines: readonly PhysicalLine[]): LogicalLine[] {
  const joined: LogicalLine[] = [];
  let index = 0;
  while (index < lines.length) {
    const first = lines[index];
    if (first === undefined) break;
    const number = index + 1;
    let open = openQuoteAfter(first.content, null);
    let extra = 0;
    let text = first.content;
    let terminatorLength = first.terminator.length;
    while (
      open !== null &&
      extra < MAX_EXTRA_MULTILINE_STRING_LINES &&
      index + extra + 1 < lines.length
    ) {
      const prev = lines[index + extra];
      extra += 1;
      const next = lines[index + extra];
      if (prev === undefined || next === undefined) break;
      text += prev.terminator + next.content;
      terminatorLength = next.terminator.length;
      open = openQuoteAfter(next.content, open);
    }
    if (open !== null) {
      joined.push({
        text: first.content,
        number,
        terminatorLength: first.terminator.length,
      });
      index += 1;
    } else {
      joined.push({ text, number, terminatorLength });
      index += extra + 1;
    }
  }
  return joined;
}

interface SourceLine {
  readonly text: readonly string[];
  readonly number: number;
  readonly startOffset: number;
  readonly utf16Prefix: readonly number[];
  readonly physical: readonly (readonly [number, number])[] | null;
}

function createSourceLine(raw: string, number: number, startOffset: number): SourceLine {
  const text = Array.from(raw);
  const utf16Prefix: number[] = new Array<number>(text.length + 1);
  utf16Prefix[0] = 0;
  let hasNewline = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (ch === '\n') hasNewline = true;
    utf16Prefix[i + 1] = (utf16Prefix[i] ?? 0) + ch.length;
  }

  let physical: (readonly [number, number])[] | null = null;
  if (hasNewline) {
    physical = new Array<readonly [number, number]>(text.length + 1);
    let line = number;
    let column = 1;
    for (let i = 0; i < text.length; i++) {
      physical[i] = [line, column];
      const ch = text[i];
      if (ch === '\n') {
        line += 1;
        column = 1;
      } else if (ch === '\r' && text[i + 1] === '\n') {
        // Keep column unchanged on the CR of CRLF so LF resets cleanly.
      } else {
        column += 1;
      }
    }
    physical[text.length] = [line, column];
  }

  return { text, number, startOffset, utf16Prefix, physical };
}

function linePosition(line: SourceLine, index: number): readonly [number, number] {
  if (line.physical !== null) {
    return line.physical[index] ?? [line.number, index + 1];
  }
  return [line.number, index + 1];
}

function lineEndColumn(line: SourceLine): number {
  return linePosition(line, line.text.length)[1];
}

function lineUtf16Len(line: SourceLine): number {
  return line.utf16Prefix[line.text.length] ?? 0;
}

function lineRange(line: SourceLine, from: number, to: number): SourceRange {
  const [fromLine, fromColumn] = linePosition(line, from);
  const [toLine, toColumn] = linePosition(line, to);
  return {
    start: {
      line: fromLine,
      column: fromColumn,
      offset: line.startOffset + (line.utf16Prefix[from] ?? 0),
    },
    end: {
      line: toLine,
      column: toColumn,
      offset: line.startOffset + (line.utf16Prefix[to] ?? 0),
    },
  };
}

interface LexerState {
  tokens: Token[];
  diagnostics: Diagnostic[];
  offset: number;
  indents: number[];
  delimiterDepth: number;
  continued: boolean;
}

function isAtLogicalLineStart(state: LexerState): boolean {
  return state.delimiterDepth === 0 && !state.continued;
}

function indentWidth(line: SourceLine, leading: number): number {
  let width = 0;
  for (let i = 0; i < leading; i++) {
    width += line.text[i] === '\t' ? 4 : 1;
  }
  return width;
}

function isWrappedLine(leading: number, line: SourceLine, state: LexerState): boolean {
  const last = state.tokens[state.tokens.length - 1];
  return indentWidth(line, leading) % 4 !== 0 && last?.kind === 'newline';
}

function isContinuationKind(kind: TokenKind): boolean {
  switch (kind) {
    case 'assign':
    case 'reassign':
    case 'plus':
    case 'minus':
    case 'star':
    case 'slash':
    case 'percent':
    case 'power':
    case 'and':
    case 'or':
    case 'comma':
    case 'question':
    case 'colon':
      return true;
    default:
      return false;
  }
}

const KEYWORD_MAP: Readonly<Record<string, SimpleTokenKind>> = {
  na: 'na',
  and: 'and',
  or: 'or',
  not: 'not',
  if: 'if',
  else: 'else',
  var: 'var',
  varip: 'varip',
  for: 'for',
  break: 'break',
  continue: 'continue',
  while: 'while',
  once: 'once',
  switch: 'switch',
};

const TYPE_KEYWORD_MAP: Readonly<Record<string, TypeKeywordName>> = {
  int: 'int',
  float: 'float',
  bool: 'bool',
  string: 'string',
  color: 'color',
};

function wordToken(word: string, range: SourceRange): Token {
  if (word === 'true') return { kind: 'bool', value: true, range };
  if (word === 'false') return { kind: 'bool', value: false, range };
  const simple = Object.hasOwn(KEYWORD_MAP, word) ? KEYWORD_MAP[word] : undefined;
  if (simple !== undefined) return { kind: simple, range };
  const typeKw = Object.hasOwn(TYPE_KEYWORD_MAP, word) ? TYPE_KEYWORD_MAP[word] : undefined;
  if (typeKw !== undefined) return { kind: 'type_keyword', value: typeKw, range };
  return { kind: 'identifier', value: word, range };
}

function twoCharOperator(first: string, second: string): SimpleTokenKind | null {
  if (first === ':' && second === '=') return 'reassign';
  if (first === '+' && second === '=') return 'plus_assign';
  if (first === '-' && second === '=') return 'minus_assign';
  if (first === '*' && second === '=') return 'star_assign';
  if (first === '/' && second === '=') return 'slash_assign';
  if (first === '%' && second === '=') return 'percent_assign';
  if (first === '=' && second === '=') return 'equal';
  if (first === '!' && second === '=') return 'not_equal';
  if (first === '<' && second === '=') return 'less_equal';
  if (first === '>' && second === '=') return 'greater_equal';
  if (first === '*' && second === '*') return 'power';
  if (first === '=' && second === '>') return 'arrow';
  return null;
}

function oneCharOperator(ch: string): SimpleTokenKind | null {
  switch (ch) {
    case '(':
      return 'left_paren';
    case ')':
      return 'right_paren';
    case '[':
      return 'left_bracket';
    case ']':
      return 'right_bracket';
    case ',':
      return 'comma';
    case '.':
      return 'dot';
    case '?':
      return 'question';
    case ':':
      return 'colon';
    case '=':
      return 'assign';
    case '+':
      return 'plus';
    case '-':
      return 'minus';
    case '*':
      return 'star';
    case '/':
      return 'slash';
    case '%':
      return 'percent';
    case '<':
      return 'less';
    case '>':
      return 'greater';
    default:
      return null;
  }
}

function lexIndentation(leading: number, line: SourceLine, state: LexerState): void {
  const width = indentWidth(line, leading);
  if (width % 4 !== 0) {
    state.diagnostics.push(
      errorDiagnostic(
        'PINE1002',
        'lexical',
        'Indentation must use multiples of four spaces.',
        lineRange(line, 0, Math.max(leading, 1)),
      ),
    );
  }

  const top = state.indents[state.indents.length - 1] ?? 0;
  if (width > top) {
    state.indents.push(width);
    state.tokens.push({ kind: 'indent', range: lineRange(line, 0, leading) });
  }
  while (width < (state.indents[state.indents.length - 1] ?? 0)) {
    state.indents.pop();
    state.tokens.push({ kind: 'dedent', range: lineRange(line, 0, leading) });
  }
}

function lexWord(start: number, line: SourceLine, state: LexerState): number {
  let end = start + 1;
  while (end < line.text.length) {
    const ch = line.text[end];
    if (ch === undefined || !(isAlphabetic(ch) || isNumeric(ch) || ch === '_')) {
      break;
    }
    end += 1;
  }
  const word = line.text.slice(start, end).join('');
  state.tokens.push(wordToken(word, lineRange(line, start, end)));
  return end;
}

function lexNumber(start: number, line: SourceLine, state: LexerState): number {
  let end = start + 1;
  let hasFraction = line.text[start] === '.';
  while (end < line.text.length) {
    const ch = line.text[end];
    if (isAsciiDigit(ch)) {
      end += 1;
    } else if (!hasFraction && ch === '.') {
      hasFraction = true;
      end += 1;
    } else {
      break;
    }
  }
  let malformed = false;
  const exp = line.text[end];
  if (exp === 'e' || exp === 'E') {
    end += 1;
    const sign = line.text[end];
    if (sign === '+' || sign === '-') {
      end += 1;
    }
    const digitsStart = end;
    while (isAsciiDigit(line.text[end])) {
      end += 1;
    }
    malformed = end === digitsStart;
    hasFraction = true;
  }

  const literal = line.text.slice(start, end).join('');
  const parsed = Number(literal);
  let value: number;
  if (!malformed && Number.isFinite(parsed)) {
    value = parsed;
  } else {
    state.diagnostics.push(
      errorDiagnostic(
        'PINE1005',
        'lexical',
        'Malformed number literal.',
        lineRange(line, start, end),
      ),
    );
    value = 0;
  }

  let int: bigint | null = null;
  if (!hasFraction) {
    try {
      const big = BigInt(literal);
      if (big <= I64_MAX) {
        int = big;
      }
    } catch {
      int = null;
    }
  }

  state.tokens.push({
    kind: 'number',
    value,
    isInteger: !hasFraction,
    int,
    range: lineRange(line, start, end),
  });
  return end;
}

function lexString(start: number, quote: string, line: SourceLine, state: LexerState): number {
  let end = start + 1;
  let value = '';
  let closed = false;
  while (end < line.text.length) {
    const ch = line.text[end] ?? '';
    if (ch === quote) {
      end += 1;
      closed = true;
      break;
    }
    if (ch === '\\') {
      const escaped = line.text[end + 1];
      if (escaped !== undefined) {
        end += 1;
        value += escaped === 'n' ? '\n' : escaped;
      } else {
        value += ch;
      }
    } else {
      value += ch;
    }
    end += 1;
  }

  const range = lineRange(line, start, end);
  if (!closed) {
    state.diagnostics.push(
      errorDiagnostic('PINE1003', 'lexical', 'Unterminated string literal.', range),
    );
  }
  state.tokens.push({ kind: 'string', value, range });
  return end;
}

function lexColor(start: number, line: SourceLine, state: LexerState): number {
  let end = start + 1;
  while (
    end < line.text.length &&
    isAsciiHexDigit(line.text[end]) &&
    end - start <= MAX_COLOR_DIGITS
  ) {
    end += 1;
  }
  const digitCount = end - start - 1;
  if (digitCount !== 6 && digitCount !== 8) {
    state.diagnostics.push(
      errorDiagnostic(
        'PINE1004',
        'lexical',
        'A hex color requires exactly six or eight digits.',
        lineRange(line, start, end),
      ),
    );
    return end;
  }
  const hex = line.text.slice(start + 1, end).join('');
  const raw = Number.parseInt(hex, 16);
  const rgba = digitCount === 6 ? ((raw << 8) | 0xff) >>> 0 : raw >>> 0;
  state.tokens.push({ kind: 'color', value: rgba, range: lineRange(line, start, end) });
  return end;
}

function lexOperator(start: number, line: SourceLine, state: LexerState): number {
  const ch = line.text[start] ?? '';
  const next = line.text[start + 1];
  if (next !== undefined) {
    const two = twoCharOperator(ch, next);
    if (two !== null) {
      state.tokens.push({ kind: two, range: lineRange(line, start, start + 2) });
      return start + 2;
    }
  }
  const one = oneCharOperator(ch);
  if (one !== null) {
    state.tokens.push({ kind: one, range: lineRange(line, start, start + 1) });
    if (ch === '(' || ch === '[') {
      state.delimiterDepth += 1;
    } else if (ch === ')' || ch === ']') {
      state.delimiterDepth = Math.max(0, state.delimiterDepth - 1);
    }
  } else {
    state.diagnostics.push(
      errorDiagnostic(
        'PINE1001',
        'lexical',
        `Unexpected character '${ch}'.`,
        lineRange(line, start, start + 1),
      ),
    );
  }
  return start + 1;
}

function lexToken(index: number, line: SourceLine, state: LexerState): number {
  const ch = line.text[index] ?? '';
  if (ch === ' ' || ch === '\t') {
    return index + 1;
  }
  if (ch === '/' && line.text[index + 1] === '/') {
    return line.text.length;
  }
  if (isAlphabetic(ch) || ch === '_') {
    return lexWord(index, line, state);
  }
  if (isAsciiDigit(ch) || (ch === '.' && isAsciiDigit(line.text[index + 1]))) {
    return lexNumber(index, line, state);
  }
  if (ch === '"' || ch === "'") {
    return lexString(index, ch, line, state);
  }
  if (ch === '#') {
    return lexColor(index, line, state);
  }
  return lexOperator(index, line, state);
}

function lexLine(line: SourceLine, state: LexerState): void {
  let leading = 0;
  while (leading < line.text.length) {
    const ch = line.text[leading];
    if (ch !== ' ' && ch !== '\t') break;
    leading += 1;
  }
  if (
    leading >= line.text.length ||
    (line.text[leading] === '/' && line.text[leading + 1] === '/')
  ) {
    return;
  }

  if (isAtLogicalLineStart(state)) {
    if (isWrappedLine(leading, line, state)) {
      state.tokens.pop();
    } else {
      lexIndentation(leading, line, state);
    }
  }

  let index = leading;
  while (index < line.text.length) {
    index = lexToken(index, line, state);
  }

  const last = state.tokens[state.tokens.length - 1];
  state.continued =
    state.delimiterDepth > 0 || (last !== undefined && isContinuationKind(last.kind));
  if (!state.continued) {
    const end = line.text.length;
    state.tokens.push({ kind: 'newline', range: lineRange(line, end, end) });
  }
}

function countCodePoints(source: string): number {
  let count = 0;
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < source.length) {
      const next = source.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      }
    }
    count += 1;
  }
  return count;
}

/** Lexes Pine source text into tokens and lexical diagnostics, with UTF-16 offsets. */
export function lex(source: string, limits?: Partial<LexLimits>): LexResult {
  const effective: LexLimits = {
    sourceCharacters: limits?.sourceCharacters ?? DEFAULT_LEX_LIMITS.sourceCharacters,
    tokens: limits?.tokens ?? DEFAULT_LEX_LIMITS.tokens,
  };

  if (countCodePoints(source) > effective.sourceCharacters) {
    return {
      tokens: [{ kind: 'eof', range: ZERO_RANGE }],
      diagnostics: [
        errorDiagnostic(
          'PINE8001',
          'resource',
          `Source exceeds the ${effective.sourceCharacters}-character limit.`,
          ZERO_RANGE,
        ),
      ],
    };
  }

  const physicalLines = splitPhysicalLines(source);
  const logicalLines = joinMultilineStrings(physicalLines);
  const state: LexerState = {
    tokens: [],
    diagnostics: [],
    offset: 0,
    indents: [0],
    delimiterDepth: 0,
    continued: false,
  };
  let lastLine = createSourceLine('', 1, 0);

  for (const logical of logicalLines) {
    const line = createSourceLine(logical.text, logical.number, state.offset);
    lastLine = line;
    lexLine(line, state);
    state.offset += lineUtf16Len(line) + logical.terminatorLength;

    if (state.tokens.length > effective.tokens) {
      const lastToken = state.tokens[state.tokens.length - 1];
      const range = lastToken !== undefined ? lastToken.range : ZERO_RANGE;
      state.diagnostics.push(
        errorDiagnostic('PINE8002', 'resource', 'Token limit exceeded.', range),
      );
      break;
    }
  }

  const eofPosition: SourcePosition = {
    line: physicalLines.length,
    column: lineEndColumn(lastLine),
    offset: source.length,
  };
  const eofRange: SourceRange = { start: eofPosition, end: eofPosition };
  while (state.indents.length > 1) {
    state.indents.pop();
    state.tokens.push({ kind: 'dedent', range: eofRange });
  }
  state.tokens.push({ kind: 'eof', range: eofRange });

  return { tokens: state.tokens, diagnostics: state.diagnostics };
}

/** Tokenizes Pine source text into tokens with UTF-16 code-unit offsets. */
export function tokenize(source: string): Token[] {
  return lex(source).tokens;
}
