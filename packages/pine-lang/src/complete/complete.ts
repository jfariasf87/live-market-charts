// Ported from DegenView src/pine_studio/editor/completion.rs (GPL-3.0-only).
import type { BuiltinCatalog } from '@md/protocol/pine';
import { scanText } from '../indent/index.ts';
import { declaredFunctions, declaredSymbols } from '../roles/index.ts';

export const COMPLETION_KINDS = [
  'user',
  'field',
  'method',
  'variable',
  'function',
  'namespace',
  'keyword',
  'type',
  'constant',
] as const;

export type CompletionKind = (typeof COMPLETION_KINDS)[number];

const KIND_RANK: Readonly<Record<CompletionKind, number>> = {
  user: 0,
  field: 1,
  method: 2,
  variable: 3,
  function: 4,
  namespace: 5,
  keyword: 6,
  type: 7,
  constant: 8,
};

const KIND_BADGE: Readonly<Record<CompletionKind, string>> = {
  user: 'u',
  field: 'p',
  method: 'm',
  variable: 'v',
  function: 'f',
  namespace: 'n',
  keyword: 'k',
  type: 't',
  constant: 'c',
};

const KIND_DETAIL: Readonly<Record<CompletionKind, string>> = {
  user: 'your symbol',
  field: 'field',
  method: 'method',
  variable: 'built-in variable',
  function: 'built-in function',
  namespace: 'namespace',
  keyword: 'keyword',
  type: 'type',
  constant: 'constant',
};

export interface CompletionItem {
  readonly label: string;
  readonly kind: CompletionKind;
  readonly badge: string;
  readonly detail: string;
  readonly callable: boolean;
}

export interface Completion {
  readonly from: number;
  readonly to: number;
  readonly items: readonly CompletionItem[];
}

const MAX_SUGGESTIONS = 200;

const KEYWORDS: readonly string[] = [
  'if',
  'else',
  'for',
  'while',
  'switch',
  'var',
  'varip',
  'import',
  'export',
  'method',
  'type',
  'enum',
  'and',
  'or',
  'not',
  'true',
  'false',
  'na',
  'break',
  'continue',
  'to',
  'by',
  'once',
];

const QUALIFIER_TYPES: readonly string[] = ['series', 'simple', 'const'];

const WORD_CHAR_RE = /^[\p{Alphabetic}\p{Number}_]$/u;

function isWordChar(ch: string): boolean {
  if (ch.length === 1) {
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
  }
  return WORD_CHAR_RE.test(ch);
}

function isAsciiDigit(ch: string | undefined): boolean {
  if (ch === undefined || ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function codePointBefore(source: string, index: number): { ch: string; len: number } | null {
  if (index <= 0) return null;
  const low = source.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = source.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) {
      return { ch: source.slice(index - 2, index), len: 2 };
    }
  }
  return { ch: source[index - 1] ?? '', len: 1 };
}

/** Whether UTF-16 offset `at` sits inside a string literal or a comment. */
function inText(source: string, at: number): boolean {
  const scan = scanText(source);
  const prev = Math.max(0, at - 1);
  const inCommentOrStringAtPrev =
    at > 0 &&
    (scan.comments.some((r) => r.from <= prev && prev < r.to) ||
      scan.strings.some((s) => s.from <= prev && prev < s.to));
  const insideString = scan.strings.some((s) => s.from < at && at < s.to + (s.terminated ? 0 : 1));
  return inCommentOrStringAtPrev || insideString;
}

function makeItem(label: string, kind: CompletionKind, callable: boolean): CompletionItem {
  return {
    label,
    kind,
    badge: KIND_BADGE[kind],
    detail: KIND_DETAIL[kind],
    callable,
  };
}

function builtinsFromCatalog(catalog: BuiltinCatalog): CompletionItem[] {
  const seen = new Set<string>();
  const items: CompletionItem[] = [];

  const add = (label: string, kind: CompletionKind, callable = kind === 'function'): void => {
    const key = `${label}\0${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(makeItem(label, kind, callable));
  };

  const variableSet = new Set(catalog.variables);
  const constantSet = new Set(catalog.constants);

  for (const name of catalog.variables) add(name, 'variable', false);
  for (const name of catalog.functions) add(name, 'function', true);
  for (const name of catalog.constants) add(name, 'constant', false);
  for (const ns of catalog.namespaces) {
    for (const member of ns.members) {
      const full = `${ns.name}.${member}`;
      if (!variableSet.has(full) && !constantSet.has(full)) {
        add(full, 'function', true);
      }
    }
  }
  for (const name of KEYWORDS) add(name, 'keyword', false);
  for (const name of catalog.types) add(name, 'type', false);
  for (const name of QUALIFIER_TYPES) add(name, 'type', false);

  return items;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function finish(
  rawItems: CompletionItem[],
  prefix: string,
  from: number,
  to: number,
): Completion | null {
  if (rawItems.length === 0) return null;
  if (rawItems.length === 1 && rawItems[0]?.label === prefix) return null;

  // One entry per spelling: the closest kind wins.
  rawItems.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || compareAscii(a.label, b.label));
  const seen = new Set<string>();
  const deduped: CompletionItem[] = [];
  for (const item of rawItems) {
    if (!seen.has(item.label)) {
      seen.add(item.label);
      deduped.push(item);
    }
  }
  if (deduped.length === 1 && deduped[0]?.label === prefix) return null;

  const lower = prefix.toLowerCase();
  deduped.sort((a, b) => {
    const aStarts = a.label.startsWith(prefix) ? 0 : 1;
    const bStarts = b.label.startsWith(prefix) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;

    const aExact = a.label.toLowerCase() === lower ? 0 : 1;
    const bExact = b.label.toLowerCase() === lower ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;

    const rankDiff = KIND_RANK[a.kind] - KIND_RANK[b.kind];
    if (rankDiff !== 0) return rankDiff;

    return compareAscii(a.label.toLowerCase(), b.label.toLowerCase());
  });

  return {
    from,
    to,
    items: deduped.slice(0, MAX_SUGGESTIONS),
  };
}

/**
 * Computes completion suggestions at UTF-16 offset `caret` in `source`, or `null` when nothing
 * should be offered. Needs at least two word characters, a trailing `.`, or `explicit === true`;
 * stays quiet inside strings and comments and when the only candidate equals the typed prefix.
 */
export function completeAt(
  source: string,
  caret: number,
  explicit: boolean,
  catalog: BuiltinCatalog,
): Completion | null {
  const clamped = Math.max(0, Math.min(caret, source.length));
  let start = clamped;
  while (start > 0) {
    const before = codePointBefore(source, start);
    if (before === null) break;
    if (before.ch === '.' || isWordChar(before.ch)) {
      start -= before.len;
    } else {
      break;
    }
  }
  while (start < clamped && source[start] === '.') {
    start += 1;
  }

  const prefix = source.slice(start, clamped);
  if (isAsciiDigit(prefix[0]) || inText(source, clamped)) {
    return null;
  }

  let letters = 0;
  for (const ch of prefix) {
    if (isWordChar(ch)) letters += 1;
  }
  const afterDot = prefix.endsWith('.');
  if (!(explicit || afterDot || letters >= 2)) {
    return null;
  }

  const lower = prefix.toLowerCase();
  const dotted = prefix.includes('.');
  const builtins = builtinsFromCatalog(catalog);

  let items: CompletionItem[] = [];
  const heads = new Set<string>();

  for (const item of builtins) {
    if (dotted) {
      if (item.label.toLowerCase().startsWith(lower)) {
        items.push(item);
      }
    } else {
      const dot = item.label.indexOf('.');
      if (dot !== -1) {
        const head = item.label.slice(0, dot);
        if (head.toLowerCase().startsWith(lower)) {
          heads.add(head);
        }
      } else if (item.label.toLowerCase().startsWith(lower)) {
        items.push(item);
      }
    }
  }

  if (!dotted) {
    for (const ns of catalog.namespaces) {
      if (ns.name.toLowerCase().startsWith(lower)) {
        heads.add(ns.name);
      }
    }
    const existingLabels = new Set(items.map((item) => item.label));
    for (const head of heads) {
      if (!existingLabels.has(head)) {
        items.push(makeItem(head, 'namespace', false));
      }
    }

    // Script-declared names shadow builtins of the same spelling.
    const user = declaredSymbols(source);
    const userFunctions = declaredFunctions(source);
    items = items.filter((item) => !user.has(item.label));
    for (const name of user) {
      if (name.toLowerCase().startsWith(lower)) {
        items.push(makeItem(name, 'user', userFunctions.has(name)));
      }
    }
  }

  return finish(items, prefix, start, clamped);
}
