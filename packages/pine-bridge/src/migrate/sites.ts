// DegenView's numbering of a script's outputs, which the style keys saved before F-01 carry
// (`plot.13.color`). DegenView's parser numbers every call from 1 as it reads the call's `)`, so a
// call inside another's arguments comes first: a call on a name or a member (`f(…)`, `ta.sma(…)`,
// `x.f().g(…)`), on `na` or a type keyword (`float(…)`), and the generic constructors
// `array.new<…>(…)`, `map.new<…>(…)` and `matrix.new<…>(…)`. A function's definition
// (`f(x) =>` at a statement's start) is not a call. An output's id there is its call's number;
// ours is its index in the scanner's `outputs` (docs/pine-ts.md §a, rule 6).
import { type Token, tokenize } from '@md/pine-lang/lexer';
import { scan } from '@md/pine-lang/scan';

const GENERIC_CONSTRUCTORS = new Set(['array.new', 'map.new', 'matrix.new']);

/** Tokens after which a name starts a statement, so `name(…) =>` there defines a function. */
const STATEMENT_STARTS = new Set<Token['kind']>(['newline', 'indent', 'dedent']);

function isName(token: Token | undefined): boolean {
  return (
    token !== undefined &&
    (token.kind === 'identifier' || token.kind === 'type_keyword' || token.kind === 'na')
  );
}

function matchingRightParen(tokens: readonly Token[], open: number): number | null {
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const kind = tokens[index]?.kind;
    if (kind === 'left_paren') depth += 1;
    else if (kind === 'right_paren') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return null;
}

/** The index of the first token of the dotted name that ends at `last`. */
function nameStart(tokens: readonly Token[], last: number): number {
  let start = last;
  while (tokens[start - 1]?.kind === 'dot' && isName(tokens[start - 2])) start -= 2;
  return start;
}

function dottedName(tokens: readonly Token[], start: number, last: number): string {
  const parts: string[] = [];
  for (let index = start; index <= last; index += 2) {
    const token = tokens[index];
    parts.push(token !== undefined && 'value' in token ? String(token.value) : 'na');
  }
  return parts.join('.');
}

/** The index of the `<` that the `>` at `close` closes, or null. */
function matchingLess(tokens: readonly Token[], close: number): number | null {
  let depth = 0;
  for (let index = close; index >= 0; index -= 1) {
    const kind = tokens[index]?.kind;
    if (kind === 'greater') depth += 1;
    else if (kind === 'less') {
      depth -= 1;
      if (depth === 0) return index;
    } else if (kind === 'newline' || kind === 'left_paren' || kind === 'right_paren') {
      return null;
    }
  }
  return null;
}

/** The last token of the callee whose call opens at `open`, or null when `(` opens no call. */
function calleeEnd(tokens: readonly Token[], open: number): number | null {
  const before = open - 1;
  if (isName(tokens[before])) return before;
  if (tokens[before]?.kind !== 'greater') return null;
  const less = matchingLess(tokens, before);
  if (less === null || !isName(tokens[less - 1])) return null;
  const last = less - 1;
  return GENERIC_CONSTRUCTORS.has(dottedName(tokens, nameStart(tokens, last), last)) ? last : null;
}

function definesFunction(tokens: readonly Token[], last: number, close: number): boolean {
  if (tokens[close + 1]?.kind !== 'arrow') return false;
  const start = nameStart(tokens, last);
  if (start !== last) return false;
  const before = tokens[start - 1];
  // `method f(…) =>` and `export f(…) =>` define one too.
  const opener =
    before !== undefined && before.kind === 'identifier' && /^(?:method|export)$/.test(before.value)
      ? tokens[start - 2]
      : before;
  return opener === undefined || STATEMENT_STARTS.has(opener.kind);
}

/**
 * DegenView's id of each output the scanner finds, by our id: `[ours, degenview]` pairs. An
 * output whose call DegenView would not have numbered (none does today) has no pair.
 */
export function degenviewOutputIds(source: string): ReadonlyMap<number, number> {
  const tokens = tokenize(source);
  const calls: { readonly close: number; readonly calleeEndOffset: number }[] = [];
  for (let open = 0; open < tokens.length; open += 1) {
    if (tokens[open]?.kind !== 'left_paren') continue;
    const last = calleeEnd(tokens, open);
    if (last === null) continue;
    const close = matchingRightParen(tokens, open);
    if (close === null || definesFunction(tokens, last, close)) continue;
    calls.push({ close, calleeEndOffset: tokens[last]?.range.end.offset ?? -1 });
  }
  calls.sort((a, b) => a.close - b.close);
  const siteByCalleeEnd = new Map<number, number>();
  calls.forEach((call, index) => {
    siteByCalleeEnd.set(call.calleeEndOffset, index + 1);
  });
  const ids = new Map<number, number>();
  for (const output of scan(source).outputs) {
    const site = siteByCalleeEnd.get(output.range.end.offset);
    if (site !== undefined) ids.set(output.id, site);
  }
  return ids;
}
