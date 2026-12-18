// Ported from DegenView src/model/chart/synthetic/ticker.rs (GPL-3.0-only).
// The tickers `ticker.heikinashi()`, `ticker.renko()`, `ticker.kagi()`, `ticker.linebreak()` and
// `ticker.pointfigure()` return, and how they are served.
//
// A script hands such a ticker to `request.security()`. The ticker is the plain symbol with the
// construction appended (`BINANCE:BTCUSDT@renko(atr,14,false,close)`), so it flows through the
// engine as any other symbol string; the security data provider splits it, fetches the real
// candles of the base symbol and builds the bars with the same builders the chart uses.
import type { Candle } from '@md/protocol/base';
import type { ConstructionSource } from '@md/protocol/layout';
import { clamp, roundHalfAway } from '../canvas/numbers.ts';
import { DEFAULT_SIZE_RULE, type ResolvedSizeRule, sanitizeSizeRule } from '../kind/index.ts';
import { buildWith, type Construction } from './build.ts';
import { DEFAULT_NOW_MS, syntheticCandles } from './shared.ts';

/** A ticker construction modifier (`TickerModifier`). */
export type TickerModifier =
  | { readonly kind: 'heikin_ashi' }
  | {
      readonly kind: 'renko';
      readonly size: ResolvedSizeRule;
      readonly wicks: boolean;
      readonly source: ConstructionSource;
    }
  | {
      readonly kind: 'kagi';
      readonly size: ResolvedSizeRule;
    }
  | {
      readonly kind: 'line_break';
      readonly lines: number;
    }
  | {
      readonly kind: 'point_and_figure';
      readonly size: ResolvedSizeRule;
      readonly reversal: number;
      readonly source: ConstructionSource;
    };

const SEPARATOR = '@';
const UINT_RE = /^\d+$/;
const NAN_RE = /^[+-]?nan$/i;

function methodToken(rule: ResolvedSizeRule): string {
  switch (rule.method) {
    case 'traditional':
      return `traditional,${rule.amount}`;
    case 'atr':
      return `atr,${rule.atrLength}`;
    case 'percent':
      return `percent,${rule.percent}`;
  }
}

function sourceToken(source: ConstructionSource): string {
  return source === 'close' ? 'close' : 'hl';
}

function parseBool(token: string | undefined): boolean | null {
  if (token === 'true') return true;
  if (token === 'false') return false;
  return null;
}

function parseUint(token: string | undefined, max: number): number | null {
  if (token === undefined || !UINT_RE.test(token)) {
    return null;
  }
  const value = Number(token);
  return Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

function parseFloatStrict(token: string | undefined): number | null {
  if (token === undefined || token.length === 0 || token.trim() !== token) {
    return null;
  }
  const value = Number(token);
  if (Number.isNaN(value)) {
    return NAN_RE.test(token) ? Number.NaN : null;
  }
  return value;
}

function parseRule(parts: readonly string[], cursor: { index: number }): ResolvedSizeRule | null {
  const method = parts[cursor.index];
  const rawValue = parts[cursor.index + 1];
  if (method === undefined || rawValue === undefined) {
    return null;
  }
  cursor.index += 2;
  switch (method) {
    case 'traditional': {
      const amount = parseFloatStrict(rawValue);
      if (amount === null) return null;
      return sanitizeSizeRule({ ...DEFAULT_SIZE_RULE, method: 'traditional', amount });
    }
    case 'atr': {
      const atrLength = parseUint(rawValue, 0xffff_ffff);
      if (atrLength === null) return null;
      return sanitizeSizeRule({ ...DEFAULT_SIZE_RULE, method: 'atr', atrLength });
    }
    case 'percent': {
      const percent = parseFloatStrict(rawValue);
      if (percent === null) return null;
      return sanitizeSizeRule({ ...DEFAULT_SIZE_RULE, method: 'percent', percent });
    }
    default:
      return null;
  }
}

function parseSource(token: string | undefined): ConstructionSource | null {
  if (token === 'close') return 'close';
  if (token === 'hl') return 'high_low';
  return null;
}

function parse(body: string): TickerModifier | null {
  if (body === 'heikinashi') {
    return { kind: 'heikin_ashi' };
  }
  const openParen = body.indexOf('(');
  if (openParen < 0 || !body.endsWith(')')) {
    return null;
  }
  const name = body.slice(0, openParen);
  const inner = body.slice(openParen + 1, -1);
  const parts = inner.split(',');
  const cursor = { index: 0 };

  let modifier: TickerModifier;
  switch (name) {
    case 'renko': {
      const size = parseRule(parts, cursor);
      if (size === null) return null;
      const wicks = parseBool(parts[cursor.index]);
      cursor.index += 1;
      if (wicks === null) return null;
      const source = parseSource(parts[cursor.index]);
      cursor.index += 1;
      if (source === null) return null;
      modifier = { kind: 'renko', size, wicks, source };
      break;
    }
    case 'kagi': {
      const size = parseRule(parts, cursor);
      if (size === null) return null;
      modifier = { kind: 'kagi', size };
      break;
    }
    case 'linebreak': {
      const parsed = parseUint(parts[cursor.index], 255);
      cursor.index += 1;
      if (parsed === null) return null;
      modifier = { kind: 'line_break', lines: clamp(parsed, 1, 20) };
      break;
    }
    case 'pointfigure': {
      const size = parseRule(parts, cursor);
      if (size === null) return null;
      const parsedReversal = parseUint(parts[cursor.index], 255);
      cursor.index += 1;
      if (parsedReversal === null) return null;
      const source = parseSource(parts[cursor.index]);
      cursor.index += 1;
      if (source === null) return null;
      modifier = {
        kind: 'point_and_figure',
        size,
        reversal: clamp(parsedReversal, 1, 20),
        source,
      };
      break;
    }
    default:
      return null;
  }

  return cursor.index === parts.length ? modifier : null;
}

/** `symbol` with `modifier` appended: the value of the matching `ticker.*()` call (`ticker::encode`). */
export function encode(symbol: string, modifier: TickerModifier): string {
  const [base] = split(symbol);
  let body: string;
  switch (modifier.kind) {
    case 'heikin_ashi':
      body = 'heikinashi';
      break;
    case 'renko':
      body = `renko(${methodToken(modifier.size)},${modifier.wicks},${sourceToken(modifier.source)})`;
      break;
    case 'kagi':
      body = `kagi(${methodToken(modifier.size)})`;
      break;
    case 'line_break':
      body = `linebreak(${modifier.lines})`;
      break;
    case 'point_and_figure':
      body = `pointfigure(${methodToken(modifier.size)},${modifier.reversal},${sourceToken(modifier.source)})`;
      break;
  }
  return `${base}${SEPARATOR}${body}`;
}

/** The plain symbol and the construction a ticker carries, if it carries one (`ticker::split`). */
export function split(ticker: string): readonly [string, TickerModifier | null] {
  const at = ticker.lastIndexOf(SEPARATOR);
  if (at < 0) {
    return [ticker, null];
  }
  const base = ticker.slice(0, at);
  const body = ticker.slice(at + 1);
  const modifier = parse(body);
  return modifier !== null ? [base, modifier] : [ticker, null];
}

/**
 * The bars `modifier` constructs from `candles` (the real candles of the base symbol), as the
 * candles `request.security()` reads (`ticker::apply`).
 */
export function apply(
  modifier: TickerModifier,
  candles: readonly Candle[],
  nowMs: number = DEFAULT_NOW_MS,
): Candle[] {
  let construction: Construction;
  switch (modifier.kind) {
    case 'heikin_ashi':
      construction = { kind: 'heikin_ashi' };
      break;
    case 'renko':
      construction = {
        kind: 'renko',
        size: modifier.size,
        source: modifier.source,
        wicks: modifier.wicks,
      };
      break;
    case 'kagi':
      construction = {
        kind: 'kagi',
        size: modifier.size,
        source: 'close',
      };
      break;
    case 'line_break':
      construction = { kind: 'line_break', lines: modifier.lines };
      break;
    case 'point_and_figure':
      construction = {
        kind: 'point_and_figure',
        size: modifier.size,
        reversal: modifier.reversal,
        source: modifier.source,
      };
      break;
  }
  return syntheticCandles(buildWith(construction, candles, nowMs));
}

/**
 * The `style`/`param` pair of `ticker.renko()` and `ticker.pointfigure()` as a size rule
 * (`ticker::size_rule`). `Traditional` reads `param` as the box size, `ATR` as the length,
 * `PercentageLTP` as a percentage of the last price; anything else is rejected.
 */
export function sizeRule(style: string, param: number): ResolvedSizeRule | null {
  if (!Number.isFinite(param) || param <= 0) {
    return null;
  }
  switch (style.toLowerCase()) {
    case 'traditional':
      return sanitizeSizeRule({ ...DEFAULT_SIZE_RULE, method: 'traditional', amount: param });
    case 'atr':
      return sanitizeSizeRule({
        ...DEFAULT_SIZE_RULE,
        method: 'atr',
        atrLength: Math.max(roundHalfAway(param), 1),
      });
    case 'percentageltp':
      return sanitizeSizeRule({ ...DEFAULT_SIZE_RULE, method: 'percent', percent: param });
    default:
      return null;
  }
}
