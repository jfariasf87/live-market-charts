// Checks that no non-test `.tsx` file of the web apps (`WEB_SOURCES`) writes visible text directly
// into a component: JSX text, visible attributes (`aria-label`, `aria-description`, `title`,
// `placeholder`, `alt`, `label`, `hint`) holding a string or template literal with letters, or a
// JSX child expression holding a string or template literal with letters. Pure over an in-memory
// list of files, so tests can plant every kind of literal and verify it fails.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export interface SourceFile {
  /** Path from the repository root, using `/`. */
  readonly path: string;
  readonly text: string;
}

export type FindingKind = 'jsx_text' | 'visible_attr' | 'jsx_child_string' | 'stale_exception';

export interface Finding {
  readonly kind: FindingKind;
  readonly path: string;
  /** 1-based line number; 0 for a stale exception. */
  readonly line: number;
  readonly text: string;
  readonly attr?: string;
}

export interface Exception {
  /** A file path from the repository root, or a folder ending with `/`. */
  readonly path: string;
  /** Exact finding text to except; when omitted, the whole file is excepted. */
  readonly text?: string;
  readonly reason: string;
}

/** Attributes whose string/template values a person sees or hears in the browser. */
export const VISIBLE_ATTRS: ReadonlySet<string> = new Set([
  'aria-label',
  'aria-description',
  'title',
  'placeholder',
  'alt',
  'label',
  'hint',
]);

/** Patterns for technical values that contain letters yet are not natural-language text. */
export const TECHNICAL_EXEMPTIONS: readonly {
  readonly name: string;
  readonly pattern: RegExp;
  readonly reason: string;
}[] = [
  {
    name: 'url',
    pattern: /^(?:https?|wss?):\/\/\S+$/i,
    reason: 'a URL is a technical address, not translatable text',
  },
  {
    name: 'css_custom_property',
    pattern: /^--[a-z0-9-]+$/i,
    reason: 'a CSS custom property name is a technical identifier',
  },
];

/** Explicit file/text exceptions, each with its reason. Every exception must stay in use. */
export const EXCEPTIONS: readonly Exception[] = [];

/** Non-letter HTML entities (punctuation and symbols) ignored before checking for letters. */
const SYMBOL_ENTITIES =
  /&(?:nbsp|mdash|ndash|hellip|times|minus|plusmn|middot|bull|larr|rarr|uarr|darr|deg|copy|reg|trade|apos|quot|amp|lt|gt);|&#\d+;|&#x[0-9a-fA-F]+;/g;

/** Whether `text` contains any Unicode letter after stripping symbol HTML entities. */
export function hasLetters(text: string): boolean {
  const cleaned = text.replace(SYMBOL_ENTITIES, ' ');
  return /\p{L}/u.test(cleaned);
}

/** Whether `text` is punctuation/symbols only or matches a documented technical exemption. */
export function isExemptText(text: string): boolean {
  const trimmed = text.trim();
  if (!hasLetters(trimmed)) return true;
  return TECHNICAL_EXEMPTIONS.some((rule) => rule.pattern.test(trimmed));
}

/** Keywords after which `<` can start a JSX element and `/` can start a regex literal. */
const BEFORE_EXPR = new Set([
  'return',
  'yield',
  'await',
  'case',
  'default',
  'else',
  'do',
  'throw',
  'typeof',
  'void',
  'in',
  'of',
  'instanceof',
  'delete',
  'new',
]);

function computeLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if ((starts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** Decodes a single JS/TS escape sequence starting after `\`, returning the character and next index. */
function decodeEscape(
  source: string,
  pos: number,
): { readonly char: string; readonly next: number } {
  const esc = source[pos];
  if (esc === 'n') return { char: '\n', next: pos + 1 };
  if (esc === 't') return { char: '\t', next: pos + 1 };
  if (esc === 'r') return { char: '\r', next: pos + 1 };
  if (esc === 'x') {
    const hex = source.slice(pos + 1, pos + 3);
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      return { char: String.fromCodePoint(Number.parseInt(hex, 16)), next: pos + 3 };
    }
  }
  if (esc === 'u') {
    if (source[pos + 1] === '{') {
      const end = source.indexOf('}', pos + 2);
      if (end !== -1) {
        const hex = source.slice(pos + 2, end);
        if (/^[0-9a-fA-F]+$/.test(hex)) {
          const cp = Number.parseInt(hex, 16);
          if (cp <= 0x10ffff) return { char: String.fromCodePoint(cp), next: end + 1 };
        }
      }
    } else {
      const hex = source.slice(pos + 1, pos + 5);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        return { char: String.fromCodePoint(Number.parseInt(hex, 16)), next: pos + 5 };
      }
    }
  }
  return { char: esc ?? '', next: pos + 1 };
}

/** Reads a quoted JS/TS string starting at `start` (pointing at `'` or `"`). */
function readString(
  source: string,
  start: number,
): { readonly value: string; readonly end: number } {
  const quote = source[start] ?? '"';
  let i = start + 1;
  let value = '';
  while (i < source.length && source[i] !== quote) {
    if (source[i] === '\\' && i + 1 < source.length) {
      const decoded = decodeEscape(source, i + 1);
      value += decoded.char;
      i = decoded.next;
    } else {
      value += source[i] ?? '';
      i += 1;
    }
  }
  return { value, end: Math.min(i + 1, source.length) };
}

/** Skips whitespace and JS comments starting at `pos`. */
function skipTrivia(source: string, pos: number): number {
  let i = pos;
  while (i < source.length) {
    const c = source[i] ?? '';
    const next = source[i + 1];
    if (/\s/.test(c)) {
      i += 1;
    } else if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
    } else if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
    } else {
      break;
    }
  }
  return i;
}

/** Skips a balanced `<...>` generic type-argument list starting at `<`. Returns -1 if unbalanced. */
function skipBalancedAngles(source: string, start: number): number {
  if (source[start] !== '<') return -1;
  let i = start + 1;
  let depth = 1;
  while (i < source.length && depth > 0) {
    const c = source[i] ?? '';
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
    } else if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
    } else if (c === "'" || c === '"') {
      i = readString(source, i).end;
    } else if (c === '=' && next === '>') {
      i += 2;
    } else if (c === '<') {
      depth += 1;
      i += 1;
    } else if (c === '>') {
      depth -= 1;
      i += 1;
    } else {
      i += 1;
    }
  }
  return depth === 0 ? i : -1;
}

/**
 * Checks whether `<` at `pos` opens a JSX element or fragment (`<>`, `<div ...>`, `<Comp<T> ...>`),
 * rejecting TypeScript generic arrows (`<T,>`, `<T extends X>`) and call signatures (`<T>(x) =>`).
 */
function isJsxOpening(source: string, pos: number): boolean {
  if (source[pos] !== '<') return false;
  if (source[pos + 1] === '>') return source.indexOf('</>', pos + 2) !== -1;
  if (!/[A-Za-z_]/.test(source[pos + 1] ?? '')) return false;

  let i = pos + 1;
  while (i < source.length && /[\w.-]/.test(source[i] ?? '')) i += 1;
  const tagName = source.slice(pos + 1, i);

  // Generic arrow `<T,>` or `<T extends ...>`.
  const afterName = skipTrivia(source, i);
  if (source[afterName] === ',') return false;
  if (source.startsWith('extends', afterName) && !/[\w$]/.test(source[afterName + 7] ?? '')) {
    return false;
  }

  // Optional JSX generic type arguments: `<Segmented<Foo<Bar>> prop={x} />`.
  if (source[i] === '<') {
    const afterArgs = skipBalancedAngles(source, i);
    if (afterArgs === -1) return false;
    i = afterArgs;
  }

  i = skipTrivia(source, i);
  const c = source[i] ?? '';
  if (c === '/' && source[i + 1] === '>') return true;
  if (c === '>') return source.indexOf(`</${tagName}>`, i + 1) !== -1;
  if (c === '{' && source.slice(i + 1, i + 4) === '...') return true;
  if (/[A-Za-z_]/.test(c)) {
    let j = i + 1;
    while (j < source.length && /[\w:-]/.test(source[j] ?? '')) j += 1;
    j = skipTrivia(source, j);
    const afterAttr = source[j] ?? '';
    if (afterAttr === '=' || afterAttr === '>' || (afterAttr === '/' && source[j + 1] === '>')) {
      return true;
    }
    // Boolean attribute followed by another attribute or spread.
    if (/[A-Za-z_{]/.test(afterAttr)) {
      return source.indexOf(`</${tagName}>`, j) !== -1 || source.indexOf('/>', j) !== -1;
    }
  }
  return false;
}

/** Splits `expr` at top-level occurrences of `op` (respecting brackets, strings, templates, comments). */
function splitTopLevel(
  expr: string,
  match: (expr: string, i: number) => number,
): {
  readonly parts: readonly { readonly text: string; readonly offset: number }[];
} {
  const parts: { readonly text: string; readonly offset: number }[] = [];
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let start = 0;
  let i = 0;

  const skipTemplate = (): void => {
    i += 1;
    while (i < expr.length && expr[i] !== '`') {
      if (expr[i] === '\\') {
        i += 2;
      } else if (expr[i] === '$' && expr[i + 1] === '{') {
        i += 2;
        let depth = 1;
        while (i < expr.length && depth > 0) {
          const ch = expr[i];
          if (ch === "'" || ch === '"') i = readString(expr, i).end;
          else if (ch === '`') skipTemplate();
          else {
            if (ch === '{') depth += 1;
            else if (ch === '}') depth -= 1;
            i += 1;
          }
        }
      } else {
        i += 1;
      }
    }
    if (i < expr.length) i += 1;
  };

  while (i < expr.length) {
    const c = expr[i] ?? '';
    const next = expr[i + 1];
    if (c === '/' && next === '/') {
      while (i < expr.length && expr[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = expr.indexOf('*/', i + 2);
      i = end === -1 ? expr.length : end + 2;
      continue;
    }
    if (c === "'" || c === '"') {
      i = readString(expr, i).end;
      continue;
    }
    if (c === '`') {
      skipTemplate();
      continue;
    }
    if (c === '(') paren += 1;
    else if (c === ')') paren = Math.max(0, paren - 1);
    else if (c === '[') bracket += 1;
    else if (c === ']') bracket = Math.max(0, bracket - 1);
    else if (c === '{') brace += 1;
    else if (c === '}') brace = Math.max(0, brace - 1);
    else if (paren === 0 && bracket === 0 && brace === 0) {
      const len = match(expr, i);
      if (len > 0) {
        parts.push({ text: expr.slice(start, i), offset: start });
        i += len;
        start = i;
        continue;
      }
    }
    i += 1;
  }
  parts.push({ text: expr.slice(start), offset: start });
  return { parts };
}

/** Finds a top-level ternary `cond ? thenPart : elsePart`, or `null` if `expr` is not one. */
function splitTernary(expr: string): {
  readonly thenPart: { readonly text: string; readonly offset: number };
  readonly elsePart: { readonly text: string; readonly offset: number };
} | null {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let ternaryDepth = 0;
  let qPos = -1;
  let i = 0;

  const skipTemplate = (): void => {
    i += 1;
    while (i < expr.length && expr[i] !== '`') {
      if (expr[i] === '\\') i += 2;
      else if (expr[i] === '$' && expr[i + 1] === '{') {
        i += 2;
        let depth = 1;
        while (i < expr.length && depth > 0) {
          const ch = expr[i];
          if (ch === "'" || ch === '"') i = readString(expr, i).end;
          else if (ch === '`') skipTemplate();
          else {
            if (ch === '{') depth += 1;
            else if (ch === '}') depth -= 1;
            i += 1;
          }
        }
      } else i += 1;
    }
    if (i < expr.length) i += 1;
  };

  while (i < expr.length) {
    const c = expr[i] ?? '';
    const next = expr[i + 1];
    if (c === '/' && next === '/') {
      while (i < expr.length && expr[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = expr.indexOf('*/', i + 2);
      i = end === -1 ? expr.length : end + 2;
      continue;
    }
    if (c === "'" || c === '"') {
      i = readString(expr, i).end;
      continue;
    }
    if (c === '`') {
      skipTemplate();
      continue;
    }
    if (c === '(') paren += 1;
    else if (c === ')') paren = Math.max(0, paren - 1);
    else if (c === '[') bracket += 1;
    else if (c === ']') bracket = Math.max(0, bracket - 1);
    else if (c === '{') brace += 1;
    else if (c === '}') brace = Math.max(0, brace - 1);
    else if (paren === 0 && bracket === 0 && brace === 0) {
      if (c === '?' && next !== '?' && next !== '.') {
        if (qPos === -1) qPos = i;
        ternaryDepth += 1;
      } else if (c === ':' && ternaryDepth > 0) {
        ternaryDepth -= 1;
        if (ternaryDepth === 0 && qPos !== -1) {
          return {
            thenPart: { text: expr.slice(qPos + 1, i), offset: qPos + 1 },
            elsePart: { text: expr.slice(i + 1), offset: i + 1 },
          };
        }
      }
    }
    i += 1;
  }
  return null;
}

/** Strips outer matching parentheses from `expr`, returning the inner slice and its offset. */
function unwrapParens(expr: string, baseOffset: number): { text: string; offset: number } {
  let start = skipTrivia(expr, 0);
  let end = expr.length;
  while (end > start && /\s/.test(expr[end - 1] ?? '')) end -= 1;
  // Also strip trailing block comment if any.
  while (start < end && expr[start] === '(' && expr[end - 1] === ')') {
    let depth = 0;
    let matches = true;
    let i = start;
    while (i < end) {
      const c = expr[i] ?? '';
      if (c === "'" || c === '"') {
        i = readString(expr, i).end;
        continue;
      }
      if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (depth === 0 && i < end - 1) {
          matches = false;
          break;
        }
      }
      i += 1;
    }
    if (!matches || depth !== 0) break;
    start = skipTrivia(expr, start + 1);
    end -= 1;
    while (end > start && /\s/.test(expr[end - 1] ?? '')) end -= 1;
  }
  return { text: expr.slice(start, end), offset: baseOffset + start };
}

/** Parses a standalone template literal `` `...` `` into static text chunks and `${...}` expressions. */
function parseTemplateLiteral(source: string): {
  readonly chunks: readonly string[];
  readonly interpolations: readonly { readonly text: string; readonly offset: number }[];
} | null {
  if (source[0] !== '`') return null;
  const chunks: string[] = [];
  const interpolations: { readonly text: string; readonly offset: number }[] = [];
  let current = '';
  let i = 1;
  while (i < source.length && source[i] !== '`') {
    if (source[i] === '\\' && i + 1 < source.length) {
      const decoded = decodeEscape(source, i + 1);
      current += decoded.char;
      i = decoded.next;
    } else if (source[i] === '$' && source[i + 1] === '{') {
      chunks.push(current);
      current = '';
      i += 2;
      const exprStart = i;
      let depth = 1;
      while (i < source.length && depth > 0) {
        const ch = source[i] ?? '';
        if (ch === "'" || ch === '"') i = readString(source, i).end;
        else if (ch === '`') {
          const nested = skipTemplateRaw(source, i);
          i = nested;
        } else {
          if (ch === '{') depth += 1;
          else if (ch === '}') depth -= 1;
          i += 1;
        }
      }
      interpolations.push({ text: source.slice(exprStart, i - 1), offset: exprStart });
    } else {
      current += source[i] ?? '';
      i += 1;
    }
  }
  if (source[i] !== '`' || i !== source.length - 1) return null;
  chunks.push(current);
  return { chunks, interpolations };
}

function skipTemplateRaw(source: string, start: number): number {
  let i = start + 1;
  while (i < source.length && source[i] !== '`') {
    if (source[i] === '\\') i += 2;
    else if (source[i] === '$' && source[i + 1] === '{') {
      i += 2;
      let depth = 1;
      while (i < source.length && depth > 0) {
        const ch = source[i] ?? '';
        if (ch === "'" || ch === '"') i = readString(source, i).end;
        else if (ch === '`') i = skipTemplateRaw(source, i);
        else {
          if (ch === '{') depth += 1;
          else if (ch === '}') depth -= 1;
          i += 1;
        }
      }
    } else i += 1;
  }
  return Math.min(i + 1, source.length);
}

/**
 * Scans a single `.tsx` source file and returns every hardcoded visible text finding.
 */
export function scanTsx(path: string, source: string): Finding[] {
  const findings: Finding[] = [];
  const lineStarts = computeLineStarts(source);
  let i = 0;

  const push = (kind: FindingKind, offset: number, text: string, attr?: string): void => {
    const finding: Finding = {
      kind,
      path,
      line: lineAt(lineStarts, offset),
      text: text.trim().replace(/\s+/g, ' '),
      ...(attr === undefined ? {} : { attr }),
    };
    findings.push(finding);
  };

  /** Checks a JS expression that produces visible output (attribute `{...}` or JSX child `{...}`). */
  const checkOutputExpr = (
    raw: string,
    baseOffset: number,
    kind: 'visible_attr' | 'jsx_child_string',
    attr?: string,
  ): void => {
    const { text, offset } = unwrapParens(raw, baseOffset);
    if (text === '') return;

    // Ternary: only its result branches produce output, never its condition.
    const ternary = splitTernary(text);
    if (ternary !== null) {
      checkOutputExpr(ternary.thenPart.text, offset + ternary.thenPart.offset, kind, attr);
      checkOutputExpr(ternary.elsePart.text, offset + ternary.elsePart.offset, kind, attr);
      return;
    }

    // `??` and `||`: either side may be the output value.
    const fallback = splitTopLevel(text, (s, k) =>
      (s[k] === '?' && s[k + 1] === '?') || (s[k] === '|' && s[k + 1] === '|') ? 2 : 0,
    );
    if (fallback.parts.length > 1) {
      for (const part of fallback.parts) {
        checkOutputExpr(part.text, offset + part.offset, kind, attr);
      }
      return;
    }

    // `&&`: only the last operand is the rendered output value.
    const guarded = splitTopLevel(text, (s, k) => (s[k] === '&' && s[k + 1] === '&' ? 2 : 0));
    if (guarded.parts.length > 1) {
      const last = guarded.parts.at(-1);
      if (last !== undefined) checkOutputExpr(last.text, offset + last.offset, kind, attr);
      return;
    }

    // String concatenation `+`: check each term.
    const sum = splitTopLevel(text, (s, k) =>
      s[k] === '+' && s[k + 1] !== '+' && s[k - 1] !== '+' ? 1 : 0,
    );
    if (sum.parts.length > 1) {
      for (const part of sum.parts) {
        checkOutputExpr(part.text, offset + part.offset, kind, attr);
      }
      return;
    }

    // Standalone string literal.
    if (text[0] === "'" || text[0] === '"') {
      const parsed = readString(text, 0);
      if (parsed.end === text.length && !isExemptText(parsed.value)) {
        push(kind, offset, parsed.value, attr);
      }
      return;
    }

    // Standalone template literal.
    if (text[0] === '`') {
      const template = parseTemplateLiteral(text);
      if (template !== null) {
        const joined = template.chunks.join(' ').trim();
        const combinedRaw = template.chunks.join('x');
        const exemptWhole = TECHNICAL_EXEMPTIONS.some((rule) => rule.pattern.test(combinedRaw));
        if (!exemptWhole && !isExemptText(joined)) {
          push(kind, offset, text, attr);
        }
        for (const interp of template.interpolations) {
          checkOutputExpr(interp.text, offset + interp.offset, kind, attr);
        }
      }
    }
  };

  /** Scans JS/TS code until EOF or matching `}` (when `stopOnBrace` is true). */
  const scanCode = (stopOnBrace: boolean): void => {
    let braceDepth = 0;
    let expectExpr = true;

    const skipTemplate = (): void => {
      i += 1;
      while (i < source.length && source[i] !== '`') {
        if (source[i] === '\\') {
          i += 2;
        } else if (source[i] === '$' && source[i + 1] === '{') {
          i += 2;
          scanCode(true);
        } else {
          i += 1;
        }
      }
      if (i < source.length) i += 1;
    };

    while (i < source.length) {
      const c = source[i] ?? '';
      const next = source[i + 1];

      if (/\s/.test(c)) {
        i += 1;
      } else if (c === '/' && next === '/') {
        while (i < source.length && source[i] !== '\n') i += 1;
      } else if (c === '/' && next === '*') {
        const end = source.indexOf('*/', i + 2);
        i = end === -1 ? source.length : end + 2;
      } else if (c === "'" || c === '"') {
        i = readString(source, i).end;
        expectExpr = false;
      } else if (c === '`') {
        skipTemplate();
        expectExpr = false;
      } else if (c === '/' && expectExpr) {
        // Regex literal.
        let inClass = false;
        i += 1;
        while (i < source.length && (inClass || source[i] !== '/')) {
          if (source[i] === '\\') i += 1;
          else if (source[i] === '[') inClass = true;
          else if (source[i] === ']') inClass = false;
          i += 1;
        }
        if (i < source.length) i += 1;
        while (/[a-z]/i.test(source[i] ?? '')) i += 1;
        expectExpr = false;
      } else if (c === '{') {
        braceDepth += 1;
        i += 1;
        expectExpr = true;
      } else if (c === '}') {
        if (stopOnBrace && braceDepth === 0) {
          i += 1;
          return;
        }
        braceDepth = Math.max(0, braceDepth - 1);
        i += 1;
        expectExpr = false;
      } else if (c === '<' && expectExpr && isJsxOpening(source, i)) {
        scanJsxElement();
        expectExpr = false;
      } else if (c === '=' && next === '>') {
        i += 2;
        expectExpr = true;
      } else if (/[A-Za-z_$]/.test(c)) {
        const start = i;
        while (/[\w$]/.test(source[i] ?? '')) i += 1;
        const word = source.slice(start, i);
        expectExpr = BEFORE_EXPR.has(word);
      } else if (/\d/.test(c)) {
        while (/[\w.]/.test(source[i] ?? '')) i += 1;
        expectExpr = false;
      } else {
        i += 1;
        expectExpr = c !== ')' && c !== ']';
      }
    }
  };

  /** Scans a JSX element starting at `<`. */
  const scanJsxElement = (): void => {
    i += 1; // consume '<'
    // Fragment `<>...</>`
    if (source[i] === '>') {
      i += 1;
      scanJsxChildren();
      return;
    }
    // Read tag name.
    while (i < source.length && /[\w.-]/.test(source[i] ?? '')) i += 1;
    // Skip optional JSX generic type arguments `<Comp<T> ...>`.
    if (source[i] === '<') {
      const after = skipBalancedAngles(source, i);
      if (after !== -1) i = after;
    }

    // Read attributes until `>` or `/>`.
    while (i < source.length) {
      i = skipTrivia(source, i);
      const c = source[i] ?? '';
      if (c === '/' && source[i + 1] === '>') {
        i += 2;
        return;
      }
      if (c === '>') {
        i += 1;
        scanJsxChildren();
        return;
      }
      if (c === '{') {
        i += 1;
        scanCode(true);
        continue;
      }
      if (/[A-Za-z_]/.test(c)) {
        const attrStart = i;
        while (i < source.length && /[\w:-]/.test(source[i] ?? '')) i += 1;
        const attrName = source.slice(attrStart, i);
        i = skipTrivia(source, i);
        if (source[i] === '=') {
          i += 1;
          i = skipTrivia(source, i);
          const valStart = i;
          const vc = source[i] ?? '';
          if (vc === '"' || vc === "'") {
            const parsed = readString(source, i);
            i = parsed.end;
            if (VISIBLE_ATTRS.has(attrName) && !isExemptText(parsed.value)) {
              push('visible_attr', valStart, parsed.value, attrName);
            }
          } else if (vc === '{') {
            i += 1;
            const exprStart = i;
            scanCode(true);
            const exprEnd = i - 1;
            if (VISIBLE_ATTRS.has(attrName)) {
              checkOutputExpr(
                source.slice(exprStart, exprEnd),
                exprStart,
                'visible_attr',
                attrName,
              );
            }
          }
        }
        continue;
      }
      i += 1;
    }
  };

  /** Scans JSX children until the matching closing tag `</...>`. */
  const scanJsxChildren = (): void => {
    while (i < source.length) {
      const c = source[i] ?? '';
      if (c === '<') {
        if (source[i + 1] === '/') {
          const closeEnd = source.indexOf('>', i + 2);
          i = closeEnd === -1 ? source.length : closeEnd + 1;
          return;
        }
        scanJsxElement();
      } else if (c === '{') {
        i += 1;
        const exprStart = i;
        scanCode(true);
        const exprEnd = i - 1;
        checkOutputExpr(source.slice(exprStart, exprEnd), exprStart, 'jsx_child_string');
      } else {
        const textStart = i;
        while (i < source.length && source[i] !== '<' && source[i] !== '{') i += 1;
        const raw = source.slice(textStart, i);
        const firstNonSpace = raw.search(/\S/);
        if (firstNonSpace !== -1 && !isExemptText(raw)) {
          push('jsx_text', textStart + firstNonSpace, raw);
        }
      }
    }
  };

  scanCode(false);
  return findings;
}

function covers(exception: Exception, path: string): boolean {
  return exception.path.endsWith('/') ? path.startsWith(exception.path) : path === exception.path;
}

/** Runs `scanTsx` across `files`, applying `exceptions` and reporting any stale exception. */
export function findViolations(
  files: readonly SourceFile[],
  exceptions: readonly Exception[] = EXCEPTIONS,
): Finding[] {
  const used = new Set<Exception>();
  const findings: Finding[] = [];

  for (const file of files) {
    const whole = exceptions.find((each) => each.text === undefined && covers(each, file.path));
    if (whole !== undefined) {
      used.add(whole);
      continue;
    }
    for (const finding of scanTsx(file.path, file.text)) {
      const excepted = exceptions.find(
        (each) => each.text === finding.text && covers(each, finding.path),
      );
      if (excepted === undefined) findings.push(finding);
      else used.add(excepted);
    }
  }

  for (const exception of exceptions) {
    if (!used.has(exception)) {
      findings.push({
        kind: 'stale_exception',
        path: exception.path,
        line: 0,
        text: exception.text ?? exception.reason,
      });
    }
  }

  return findings;
}

const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', 'test']);

function isTestFile(relPath: string): boolean {
  return (
    /\.(?:test|spec)\.tsx$/.test(relPath) ||
    /(?:^|\/)testing\.tsx$/.test(relPath) ||
    relPath.split('/').includes('test')
  );
}

function listTsx(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
        out.push(...listTsx(join(dir, entry.name)));
      }
    } else if (entry.name.endsWith('.tsx')) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const sources = ['apps/web/src'];

/** The sources of every web app here. */
export const WEB_SOURCES: readonly string[] = sources;

/** Loads all non-test `.tsx` files of `WEB_SOURCES` from `repoRoot`. */
export function loadWebTsxFiles(repoRoot: string): SourceFile[] {
  return WEB_SOURCES.flatMap((source) => listTsx(join(repoRoot, ...source.split('/'))))
    .map((abs) => ({ abs, rel: relative(repoRoot, abs).split(sep).join('/') }))
    .filter(({ rel }) => !isTestFile(rel))
    .sort((a, b) => a.rel.localeCompare(b.rel))
    .map(({ abs, rel }) => ({ path: rel, text: readFileSync(abs, 'utf8') }));
}
