// Ported from DegenView src/pine_studio/editor/syntax/mod.rs and
// src/model/editor_theme/roles.rs (GPL-3.0-only).
import type { BuiltinCatalog } from '@md/protocol/pine';
import { type Token, tokenize } from '../lexer/index.ts';

export const SYNTAX_ROLES = [
  'default',
  'comment',
  'string',
  'escape',
  'number',
  'literal',
  'user_variable',
  'parameter',
  'builtin_variable',
  'builtin_constant',
  'namespace',
  'user_function',
  'builtin_function',
  'keyword',
  'control_keyword',
  'type',
  'operator',
  'punctuation',
  'directive',
  'color_literal',
] as const;

export type SyntaxRole = (typeof SYNTAX_ROLES)[number];

export interface RoleSpan {
  readonly from: number;
  readonly to: number;
  readonly role: SyntaxRole;
}

const BASE_NAMESPACES: readonly string[] = [
  'color',
  'math',
  'ta',
  'str',
  'array',
  'matrix',
  'map',
  'line',
  'label',
  'box',
  'table',
  'linefill',
  'polyline',
  'chart',
  'strategy',
  'syminfo',
  'timeframe',
  'session',
  'barstate',
  'request',
  'input',
  'display',
  'size',
  'shape',
  'location',
  'extend',
  'xloc',
  'yloc',
  'barmerge',
  'scale',
  'dayofweek',
  'currency',
  'format',
  'order',
  'position',
  'plot',
  'hline',
  'text',
  'font',
  'alert',
  'adjustment',
  'backadjustment',
  'settlement_as_close',
];

const QUALIFIERS = new Set(['series', 'simple', 'const', 'input']);
const RESERVED_WORDS = new Set(['import', 'export', 'method', 'type', 'enum', 'as']);
const CONTROL_WORDS = new Set(['in', 'to']);

interface CatalogIndex {
  readonly namespaces: ReadonlySet<string>;
  readonly functions: ReadonlySet<string>;
  readonly variables: ReadonlySet<string>;
  readonly constants: ReadonlySet<string>;
  readonly types: ReadonlySet<string>;
}

function indexCatalog(catalog: BuiltinCatalog): CatalogIndex {
  const namespaces = new Set<string>(BASE_NAMESPACES);
  for (const ns of catalog.namespaces) {
    namespaces.add(ns.name);
  }
  const addHead = (name: string): void => {
    const dot = name.indexOf('.');
    if (dot > 0) {
      namespaces.add(name.slice(0, dot));
    }
  };
  for (const name of catalog.variables) addHead(name);
  for (const name of catalog.functions) addHead(name);
  for (const name of catalog.constants) addHead(name);

  return {
    namespaces,
    functions: new Set(catalog.functions),
    variables: new Set(catalog.variables),
    constants: new Set(catalog.constants),
    types: new Set(catalog.types),
  };
}

function tokenName(token: Token): string | null {
  if (token.kind === 'identifier' || token.kind === 'type_keyword') {
    return token.value;
  }
  return null;
}

function isFunctionDefinition(tokens: readonly Token[], nameIndex: number): boolean {
  let depth = 0;
  for (let i = nameIndex + 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === undefined) break;
    if (tok.kind === 'left_paren') {
      depth += 1;
    } else if (tok.kind === 'right_paren') {
      depth -= 1;
      if (depth === 0) {
        return tokens[i + 1]?.kind === 'arrow';
      }
    } else if (tok.kind === 'newline' || tok.kind === 'eof') {
      return false;
    }
  }
  return false;
}

function declaredNamesFromTokens(tokens: readonly Token[]): Set<string> {
  const declared = new Set<string>();
  let depth = 0;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token.kind === 'left_paren' || token.kind === 'left_bracket') {
      depth += 1;
    } else if (token.kind === 'right_paren' || token.kind === 'right_bracket') {
      depth = Math.max(0, depth - 1);
    } else if (token.kind === 'identifier') {
      const previous = index > 0 ? tokens[index - 1]?.kind : undefined;
      const next = tokens[index + 1]?.kind;
      if (previous === 'dot') continue;
      const assigned = depth === 0 && (next === 'assign' || next === 'reassign');
      const afterFor = previous === 'for';
      const defines = next === 'left_paren' && isFunctionDefinition(tokens, index);
      if (assigned || afterFor || defines) {
        declared.add(token.value);
      }
    }
  }
  return declared;
}

function definedFunctionsFromTokens(tokens: readonly Token[]): Set<string> {
  const functions = new Set<string>();
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined || token.kind !== 'identifier') continue;
    const afterDot = index > 0 && tokens[index - 1]?.kind === 'dot';
    const isCall = tokens[index + 1]?.kind === 'left_paren';
    if (!afterDot && isCall && isFunctionDefinition(tokens, index)) {
      functions.add(token.value);
    }
  }
  return functions;
}

/** The names the script declares (assignment targets, functions, loop variables). */
export function declaredSymbols(source: string): Set<string> {
  return declaredNamesFromTokens(tokenize(source));
}

/** The declared names that are functions (`name(args) =>`). */
export function declaredFunctions(source: string): Set<string> {
  return definedFunctionsFromTokens(tokenize(source));
}

function rolesOf(
  names: readonly string[],
  headToken: Token,
  isCall: boolean,
  user: SyntaxRole | null,
  namedArgument: boolean,
  next: Token | undefined,
  catalog: CatalogIndex,
): SyntaxRole[] {
  const roles: SyntaxRole[] = new Array<SyntaxRole>(names.length).fill('default');
  const head = names[0] ?? '';
  if (user !== null) {
    roles[0] = user;
    if (user === 'namespace' && isCall && names.length > 1) {
      roles[names.length - 1] = 'user_function';
    }
    return roles;
  }

  if (names.length === 1) {
    if (namedArgument) {
      return roles;
    }
    const typeStart =
      next !== undefined && (next.kind === 'identifier' || next.kind === 'type_keyword');
    if (headToken.kind === 'type_keyword') {
      roles[0] = isCall ? 'builtin_function' : 'type';
    } else if (CONTROL_WORDS.has(head) && !isCall) {
      roles[0] = 'control_keyword';
    } else if (RESERVED_WORDS.has(head) && !isCall) {
      roles[0] = 'keyword';
    } else if (QUALIFIERS.has(head) && !isCall && typeStart) {
      roles[0] = 'type';
    } else if (
      // `syntax/mod.rs` asks `OBJECT_TYPES` here. The catalog's `types` also holds every
      // `ValueType`, `time` among them, which is a variable too: a name that is both is a type
      // only where a declaration names one (`time t = …`).
      catalog.types.has(head) &&
      (!catalog.variables.has(head) || typeStart)
    ) {
      roles[0] = isCall ? 'builtin_function' : 'type';
    } else if (isCall) {
      roles[0] = catalog.functions.has(head) ? 'builtin_function' : 'default';
    } else if (catalog.variables.has(head)) {
      roles[0] = 'builtin_variable';
    } else {
      roles[0] = 'default';
    }
    return roles;
  }

  if (!catalog.namespaces.has(head)) {
    return roles;
  }
  const full = names.join('.');
  const last = names.length - 1;
  roles.fill('namespace');
  if (catalog.constants.has(full)) {
    roles[last] = 'builtin_constant';
  } else if (isCall) {
    roles[last] = 'builtin_function';
  } else if (catalog.variables.has(full)) {
    roles[last] = 'builtin_variable';
  } else {
    roles[last] = 'default';
  }
  return roles;
}

interface StringPart {
  readonly from: number;
  readonly to: number;
  readonly escape: boolean;
}

function stringParts(source: string, from: number, to: number): StringPart[] {
  const parts: StringPart[] = [];
  let plainFrom = from;
  let i = from;
  while (i < to) {
    if (source.charCodeAt(i) !== 92) {
      i += 1;
      continue;
    }
    if (i + 1 >= to) {
      break;
    }
    // Backslash + next Unicode scalar value (2 UTF-16 units if surrogate pair).
    const nextCode = source.charCodeAt(i + 1);
    const nextLen =
      nextCode >= 0xd800 &&
      nextCode <= 0xdbff &&
      i + 2 < to &&
      source.charCodeAt(i + 2) >= 0xdc00 &&
      source.charCodeAt(i + 2) <= 0xdfff
        ? 2
        : 1;
    const escEnd = i + 1 + nextLen;
    if (plainFrom < i) {
      parts.push({ from: plainFrom, to: i, escape: false });
    }
    parts.push({ from: i, to: escEnd, escape: true });
    plainFrom = escEnd;
    i = escEnd;
  }
  if (plainFrom < to) {
    parts.push({ from: plainFrom, to, escape: false });
  }
  return parts;
}

function directiveEnd(comment: string): number | null {
  if (!comment.startsWith('//@')) return null;
  let nameLen = 0;
  for (let i = 3; i < comment.length; i++) {
    const code = comment.charCodeAt(i);
    const isLetterOrUnderscore =
      (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
    if (!isLetterOrUnderscore) break;
    nameLen += 1;
  }
  if (nameLen === 0) return null;
  let end = 3 + nameLen;
  if (comment.charCodeAt(end) === 61) {
    let digits = 0;
    for (let i = end + 1; i < comment.length; i++) {
      const code = comment.charCodeAt(i);
      if (code < 48 || code > 57) break;
      digits += 1;
    }
    if (digits > 0) {
      end += 1 + digits;
    }
  }
  return end;
}

/**
 * Classifies Pine source text into sorted, non-overlapping syntax role spans (UTF-16 offsets).
 * Spans cover only text with a role other than `'default'`.
 */
export function classify(source: string, catalog: BuiltinCatalog): RoleSpan[] {
  const tokens = tokenize(source);
  const index = indexCatalog(catalog);
  const declared = declaredNamesFromTokens(tokens);
  const functions = definedFunctionsFromTokens(tokens);
  const spans: RoleSpan[] = [];
  const strings: { readonly from: number; readonly to: number }[] = [];

  const push = (from: number, to: number, role: SyntaxRole): void => {
    if (from < to && role !== 'default') {
      spans.push({ from, to, role });
    }
  };

  let i = 0;
  let parenDepth = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === undefined) break;
    const from = token.range.start.offset;
    const to = token.range.end.offset;
    const next = tokens[i + 1];

    if (token.kind === 'identifier' || token.kind === 'type_keyword') {
      if (i > 0 && tokens[i - 1]?.kind === 'dot') {
        i += 1;
        continue;
      }
      const chain: number[] = [i];
      while (true) {
        const last = chain[chain.length - 1];
        if (last === undefined) break;
        const maybeDot = tokens[last + 1];
        const maybeMember = tokens[last + 2];
        if (
          maybeDot?.kind === 'dot' &&
          maybeMember !== undefined &&
          tokenName(maybeMember) !== null
        ) {
          chain.push(last + 2);
        } else {
          break;
        }
      }
      const lastChainIndex = chain[chain.length - 1] ?? i;
      const end = lastChainIndex + 1;
      const names = chain.map((idx) => {
        const tok = tokens[idx];
        return tok !== undefined ? (tokenName(tok) ?? '') : '';
      });
      const isCall = tokens[end]?.kind === 'left_paren';
      const namedArgument = parenDepth > 0 && next?.kind === 'assign';
      const headName = names[0] ?? '';
      const user: SyntaxRole | null =
        !namedArgument && declared.has(headName)
          ? functions.has(headName)
            ? 'user_function'
            : 'user_variable'
          : null;
      const roles = rolesOf(names, token, isCall, user, namedArgument, next, index);
      for (let pos = 0; pos < chain.length; pos++) {
        const tokIdx = chain[pos];
        if (tokIdx === undefined) continue;
        const tok = tokens[tokIdx];
        const role = roles[pos] ?? 'default';
        if (tok !== undefined) {
          push(tok.range.start.offset, tok.range.end.offset, role);
        }
        if (pos + 1 < chain.length) {
          const dotTok = tokens[tokIdx + 1];
          if (dotTok !== undefined) {
            push(dotTok.range.start.offset, dotTok.range.end.offset, 'punctuation');
          }
        }
      }
      i = end;
      continue;
    }

    switch (token.kind) {
      case 'number':
        push(from, to, 'number');
        break;
      case 'color':
        push(from, to, 'color_literal');
        break;
      case 'bool':
        push(from, to, 'literal');
        break;
      case 'na':
        push(from, to, next?.kind === 'left_paren' ? 'builtin_function' : 'literal');
        break;
      case 'string':
        strings.push({ from, to });
        for (const part of stringParts(source, from, to)) {
          push(part.from, part.to, part.escape ? 'escape' : 'string');
        }
        break;
      case 'and':
      case 'or':
      case 'not':
      case 'var':
      case 'varip':
        push(from, to, 'keyword');
        break;
      case 'if':
      case 'else':
      case 'for':
      case 'break':
      case 'continue':
      case 'while':
      case 'once':
      case 'switch':
        push(from, to, 'control_keyword');
        break;
      case 'left_paren':
        parenDepth += 1;
        push(from, to, 'punctuation');
        break;
      case 'right_paren':
        parenDepth = Math.max(0, parenDepth - 1);
        push(from, to, 'punctuation');
        break;
      case 'left_bracket':
      case 'right_bracket':
      case 'comma':
      case 'dot':
        push(from, to, 'punctuation');
        break;
      case 'plus':
      case 'minus':
      case 'star':
      case 'slash':
      case 'percent':
      case 'power':
      case 'assign':
      case 'reassign':
      case 'plus_assign':
      case 'minus_assign':
      case 'star_assign':
      case 'slash_assign':
      case 'percent_assign':
      case 'equal':
      case 'not_equal':
      case 'less':
      case 'less_equal':
      case 'greater':
      case 'greater_equal':
      case 'question':
      case 'colon':
      case 'arrow':
        push(from, to, 'operator');
        break;
      default:
        break;
    }
    i += 1;
  }

  // `//` comments and `//@` directives: the lexer drops them, so scan outside string spans.
  let lineStart = 0;
  for (const line of source.split('\n')) {
    let search = 0;
    while (true) {
      const found = line.indexOf('//', search);
      if (found === -1) break;
      const at = lineStart + found;
      if (strings.some((s) => s.from <= at && at < s.to)) {
        search = found + 2;
        continue;
      }
      const end = lineStart + line.length;
      const dirLen = directiveEnd(source.slice(at, end));
      if (dirLen !== null) {
        const stop = at + dirLen;
        spans.push({ from: at, to: stop, role: 'directive' });
        if (stop < end) {
          spans.push({ from: stop, to: end, role: 'comment' });
        }
      } else {
        spans.push({ from: at, to: end, role: 'comment' });
      }
      break;
    }
    lineStart += line.length + 1;
  }

  spans.sort((a, b) => a.from - b.from || b.to - a.to);

  const kept: RoleSpan[] = [];
  for (const span of spans) {
    const last = kept[kept.length - 1];
    if (last !== undefined && span.from < last.to) {
      continue;
    }
    kept.push(span);
  }
  return kept;
}
