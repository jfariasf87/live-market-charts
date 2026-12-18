// Ported from DegenView src/pine_studio/editor/edit_ops.rs (GPL-3.0-only).
import { type Token, tokenize } from '../lexer/index.ts';

export const INDENT_WIDTH = 4;
export const INDENT_UNIT = '    ';

interface TextSpan {
  readonly from: number;
  readonly to: number;
}

interface StringSpan extends TextSpan {
  readonly terminated: boolean;
}

interface DelimiterEntry {
  readonly pos: number;
  readonly ch: '(' | ')' | '[' | ']';
  partner: number | null;
}

export interface TextScan {
  readonly comments: readonly TextSpan[];
  readonly strings: readonly StringSpan[];
  readonly delimiters: readonly DelimiterEntry[];
}

/** Scans comments, single-line strings and `( ) [ ]` delimiters in UTF-16 offsets. */
export function scanText(source: string): TextScan {
  const comments: TextSpan[] = [];
  const strings: StringSpan[] = [];
  const delimiters: DelimiterEntry[] = [];
  const stack: number[] = [];

  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i);
      const end = nl === -1 ? n : nl;
      comments.push({ from: i, to: end });
      i = end;
    } else if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i += 1;
      let terminated = false;
      while (i < n && source[i] !== '\n') {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          terminated = true;
          i += 1;
          break;
        }
        i += 1;
      }
      const end = Math.min(i, n);
      strings.push({ from: start, to: end, terminated });
      i = end;
    } else if (ch === '(' || ch === '[') {
      stack.push(delimiters.length);
      delimiters.push({ pos: i, ch, partner: null });
      i += 1;
    } else if (ch === ')' || ch === ']') {
      const open = ch === ')' ? '(' : '[';
      const index = delimiters.length;
      const top = stack[stack.length - 1];
      let partner: number | null = null;
      if (top !== undefined && delimiters[top]?.ch === open) {
        stack.pop();
        partner = top;
        const opener = delimiters[top];
        if (opener !== undefined) {
          opener.partner = index;
        }
      }
      delimiters.push({ pos: i, ch, partner });
      i += 1;
    } else {
      i += 1;
    }
  }

  return { comments, strings, delimiters };
}

function enclosingOpener(scan: TextScan, at: number): number | null {
  const stack: number[] = [];
  for (let index = 0; index < scan.delimiters.length; index++) {
    const entry = scan.delimiters[index];
    if (entry === undefined || entry.pos >= at) break;
    if (entry.ch === '(' || entry.ch === '[') {
      stack.push(index);
    } else {
      const top = stack[stack.length - 1];
      if (top !== undefined && scan.delimiters[top]?.partner === index) {
        stack.pop();
      }
    }
  }
  return stack[stack.length - 1] ?? null;
}

function lineTokens(lineText: string): Token[] {
  return tokenize(lineText).filter(
    (t) => t.kind !== 'newline' && t.kind !== 'indent' && t.kind !== 'dedent' && t.kind !== 'eof',
  );
}

/**
 * Whether a line made of these tokens expects an indented body: `if`, `else`, `for`, `while`,
 * `once`, `switch`, a trailing `=>`, a `type`/`enum` header, or `x = if ...` / `x = switch ...`.
 */
function opensBlock(tokens: readonly Token[]): boolean {
  let slice = tokens;
  const firstToken = slice[0];
  if (firstToken?.kind === 'identifier' && firstToken.value === 'export' && slice.length > 1) {
    slice = slice.slice(1);
  }
  const first = slice[0];
  if (first === undefined) return false;
  if (
    first.kind === 'if' ||
    first.kind === 'else' ||
    first.kind === 'for' ||
    first.kind === 'while' ||
    first.kind === 'once' ||
    first.kind === 'switch'
  ) {
    return true;
  }
  const last = slice[slice.length - 1];
  if (last?.kind === 'arrow') {
    return true;
  }
  if (
    first.kind === 'identifier' &&
    (first.value === 'type' || first.value === 'enum') &&
    slice.length === 2 &&
    slice[1]?.kind === 'identifier'
  ) {
    return true;
  }
  const assignIdx = slice.findIndex((t) => t.kind === 'assign' || t.kind === 'reassign');
  if (assignIdx !== -1) {
    const afterAssign = slice[assignIdx + 1];
    if (afterAssign !== undefined && (afterAssign.kind === 'if' || afterAssign.kind === 'switch')) {
      return true;
    }
  }
  return false;
}

/** Whether a line ending in this token continues onto the next line (the lexer's rule). */
function continuesLine(token: Token | undefined): boolean {
  if (token === undefined) return false;
  switch (token.kind) {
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

interface LineInfo {
  readonly text: string;
  readonly startOffset: number;
  readonly indent: number;
  readonly blank: boolean;
}

function splitLinesWithOffsets(source: string): LineInfo[] {
  const result: LineInfo[] = [];
  let start = 0;
  const pushLine = (text: string, startOffset: number): void => {
    let indent = 0;
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === ' ') {
        indent += 1;
      } else if (ch === '\t') {
        indent += INDENT_WIDTH;
      } else {
        break;
      }
      i += 1;
    }
    const blank = text.trim().length === 0;
    result.push({ text, startOffset, indent, blank });
  };

  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) {
      const end = i > start && source.charCodeAt(i - 1) === 13 ? i - 1 : i;
      pushLine(source.slice(start, end), start);
      start = i + 1;
    }
  }
  pushLine(source.slice(start), start);
  return result;
}

function startsIfBranch(tokens: readonly Token[]): boolean {
  const first = tokens[0];
  if (first === undefined) return false;
  if (first.kind === 'if') return true;
  const assignIdx = tokens.findIndex((t) => t.kind === 'assign' || t.kind === 'reassign');
  if (assignIdx !== -1 && tokens[assignIdx + 1]?.kind === 'if') {
    return true;
  }
  return false;
}

/**
 * Where an `else` on line `targetIndex`, typed at `typedIndent`, goes: under the `if` it belongs
 * to. Of the `if` chains still open for an `else`, that is the innermost one not deeper than where
 * the `else` was typed, so one typed at an outer `if`'s level stays with that `if` (its
 * indentation is what says which `if` it belongs to); left of all of them, the outermost.
 */
function elseIndent(lines: readonly LineInfo[], targetIndex: number, typedIndent: number): number {
  const ifStack: number[] = [];
  for (let i = 0; i < targetIndex; i++) {
    const info = lines[i];
    if (info === undefined || info.blank) continue;
    const toks = lineTokens(info.text);
    const first = toks[0];
    if (first === undefined) continue;

    while (ifStack.length > 0 && (ifStack[ifStack.length - 1] ?? 0) > info.indent) {
      ifStack.pop();
    }

    if (first.kind === 'else') {
      if (toks[1]?.kind === 'if') {
        if (ifStack[ifStack.length - 1] !== info.indent) {
          ifStack.push(info.indent);
        }
      } else if (ifStack[ifStack.length - 1] === info.indent) {
        ifStack.pop();
      }
    } else if (startsIfBranch(toks)) {
      if (ifStack[ifStack.length - 1] === info.indent) {
        ifStack.pop();
      }
      ifStack.push(info.indent);
    } else if (ifStack[ifStack.length - 1] === info.indent) {
      ifStack.pop();
    }
  }
  for (let k = ifStack.length - 1; k >= 0; k--) {
    const indent = ifStack[k];
    if (indent !== undefined && indent <= typedIndent) return indent;
  }
  // With no `if` to line up with, the `else` stays where it was typed.
  return ifStack[0] ?? typedIndent;
}

/**
 * Computes the indentation column (in spaces, 4 spaces per unit) for 1-based `line` in `source`:
 * where a new line typed there starts, given the lines above it.
 */
export function indentFor(source: string, line: number): number {
  if (line <= 1) return 0;
  const lines = splitLinesWithOffsets(source);
  const targetIndex = line - 1;
  const target = lines[targetIndex];
  const targetStartOffset = target !== undefined ? target.startOffset : source.length;
  const targetTrimmed = target !== undefined ? target.text.trim() : '';

  // 1. Inside an unclosed `(` or `[`: align to opener + 4, or align closing `)`/`]` with opener.
  const scan = scanText(source);
  const openerIdx = enclosingOpener(scan, targetStartOffset);
  if (openerIdx !== null) {
    const opener = scan.delimiters[openerIdx];
    if (opener !== undefined) {
      let openerIndent = 0;
      for (let i = Math.min(targetIndex - 1, lines.length - 1); i >= 0; i--) {
        const info = lines[i];
        if (info !== undefined && info.startOffset <= opener.pos) {
          openerIndent = info.indent;
          break;
        }
      }
      const closer = opener.ch === '(' ? ')' : ']';
      if (targetTrimmed.startsWith(closer)) {
        return openerIndent;
      }
      return openerIndent + INDENT_WIDTH;
    }
  }

  // 2. `else` / `else if` aligns with its matching `if`.
  const targetTokens = targetTrimmed.length > 0 ? lineTokens(targetTrimmed) : [];
  if (targetTokens[0]?.kind === 'else') {
    return elseIndent(lines, targetIndex, target?.indent ?? 0);
  }

  // 3. The line above. A blank one gives its own indentation, as Return does in DegenView (the new
  // line keeps the indentation of the line it breaks): pressing Return twice inside a block stays
  // in it, and a blank line the author dedented starts the next statement there.
  const prevIndex = Math.min(targetIndex - 1, lines.length - 1);
  const prev = lines[prevIndex];
  if (prev === undefined) return 0;
  if (prev.blank) return prev.indent;
  const prevTokens = lineTokens(prev.text);

  // 4. The line above opens a block (`if`, `for`, `while`, `switch`, `=>`, `type`, ...).
  if (opensBlock(prevTokens)) {
    return prev.indent + INDENT_WIDTH;
  }

  // 5. Continuation line (`+`, `=`, `,`, ... at end of previous line).
  if (continuesLine(prevTokens[prevTokens.length - 1])) {
    // Check if the previous line was itself already continuing an earlier line; if so keep its indent.
    let earlierIndex = prevIndex - 1;
    while (earlierIndex >= 0 && lines[earlierIndex]?.blank) {
      earlierIndex -= 1;
    }
    if (earlierIndex >= 0) {
      const earlier = lines[earlierIndex];
      if (earlier !== undefined) {
        const earlierTokens = lineTokens(earlier.text);
        if (
          continuesLine(earlierTokens[earlierTokens.length - 1]) &&
          prev.indent > earlier.indent
        ) {
          return prev.indent;
        }
      }
    }
    return prev.indent + INDENT_WIDTH;
  }

  // 6. The line above ends a statement continued from earlier lines (`a = 1 +` / `    2`): the
  // next line starts where that statement did, one level in when the statement opens a block (a
  // long `if` condition). Lines without tokens (blank, comment-only) do not end a continuation,
  // as the lexer skips them.
  let start = prevIndex;
  for (let i = prevIndex - 1; i >= 0; i--) {
    const earlier = lines[i];
    if (earlier === undefined) break;
    const earlierTokens = lineTokens(earlier.text);
    if (earlierTokens.length === 0) continue;
    if (!continuesLine(earlierTokens[earlierTokens.length - 1])) break;
    start = i;
  }
  const first = lines[start];
  if (start < prevIndex && first !== undefined) {
    const statement = lines.slice(start, prevIndex + 1).flatMap((info) => lineTokens(info.text));
    if (opensBlock(statement)) return first.indent + INDENT_WIDTH;
    if (prev.indent > first.indent) return first.indent;
  }

  // 7. Dedent after `break` / `continue`: nothing after them in their block would run.
  const prevFirst = prevTokens[0];
  if (prevFirst?.kind === 'break' || prevFirst?.kind === 'continue') {
    return Math.max(0, prev.indent - INDENT_WIDTH);
  }

  return prev.indent;
}
