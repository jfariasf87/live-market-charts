// Ported from DegenView src/store/watchlist/mod.rs (GPL-3.0-only).
// Per-market flags over `@md/protocol/watchlist`'s `MarketFlags`: a flag belongs to the market, not
// to a list, so it is kept once per `marketKey` and written under the market's canonical spelling.
import type { MarketRef } from '@md/protocol/base';
import {
  MAX_MARKET_FLAGS,
  type MarketFlag,
  type MarketFlags,
  type WatchlistFlag,
} from '@md/protocol/watchlist';
import { canonicalMarket, marketKey } from '../market/instrument/instrument.ts';
import { err, ok, type WatchlistResult } from './errors.ts';

/** What a flag operation left: the flags, and whether they differ from what was passed in. */
export interface FlagsChange {
  readonly flags: MarketFlags;
  readonly changed: boolean;
}

/** A market's flag, whichever spelling of it is asked about. */
export function getMarketFlag(state: MarketFlags, market: MarketRef): WatchlistFlag | undefined {
  const key = marketKey(market);
  return state.flags.find((entry) => marketKey(entry.market) === key)?.color;
}

/**
 * Flags a market, replacing its colour if it had one (`WatchlistStore::set_flag`). Any spelling
 * of the market finds its flag; the market keeps one flag, under its canonical spelling. Setting
 * the colour it already has changes nothing. Fails with `list_full` when `MAX_MARKET_FLAGS`
 * markets are flagged already.
 */
export function setMarketFlag(
  state: MarketFlags,
  market: MarketRef,
  color: WatchlistFlag,
): WatchlistResult<FlagsChange> {
  const key = marketKey(market);
  const matches = state.flags.filter((entry) => marketKey(entry.market) === key);
  if (matches.length === 1 && matches[0]?.color === color) {
    return ok({ flags: state, changed: false });
  }
  if (matches.length === 0 && state.flags.length >= MAX_MARKET_FLAGS) {
    return err({ kind: 'list_full' });
  }
  const flag: MarketFlag = { market: canonicalMarket(market), color };
  const flags: MarketFlag[] = [];
  let placed = false;
  for (const entry of state.flags) {
    if (marketKey(entry.market) !== key) {
      flags.push(entry);
    } else if (!placed) {
      flags.push(flag);
      placed = true;
    }
  }
  if (!placed) {
    flags.push(flag);
  }
  return ok({ flags: { ...state, flags }, changed: true });
}

/** Clears a market's flag, whichever spelling names it; a market without one is left as it is. */
export function clearMarketFlag(state: MarketFlags, market: MarketRef): FlagsChange {
  const key = marketKey(market);
  const flags = state.flags.filter((entry) => marketKey(entry.market) !== key);
  if (flags.length === state.flags.length) {
    return { flags: state, changed: false };
  }
  return { flags: { ...state, flags }, changed: true };
}

/**
 * Flags saved under a spelling the key no longer uses (`BINANCE:BTC`) move to the market's
 * canonical spelling, and a flag already under that spelling wins (`respell_flags`). Each market
 * keeps its place: the first of its flags in `state` says where.
 */
export function rekeyMarketFlags(state: MarketFlags): FlagsChange {
  const winners = new Map<string, MarketFlag>();
  for (const entry of state.flags) {
    const key = marketKey(entry.market);
    const canonical = canonicalMarket(entry.market);
    const isCanonical = canonical.symbol === entry.market.symbol;
    const held = winners.get(key);
    const heldIsCanonical =
      held !== undefined && canonicalMarket(held.market).symbol === held.market.symbol;
    if (held === undefined || (isCanonical && !heldIsCanonical)) {
      winners.set(key, entry);
    }
  }
  const flags: MarketFlag[] = [];
  const placed = new Set<string>();
  for (const entry of state.flags) {
    const key = marketKey(entry.market);
    const winner = winners.get(key);
    if (winner === undefined || placed.has(key)) {
      continue;
    }
    placed.add(key);
    flags.push({ market: canonicalMarket(winner.market), color: winner.color });
  }
  const changed =
    flags.length !== state.flags.length ||
    flags.some(
      (flag, index) =>
        flag.market.symbol !== state.flags[index]?.market.symbol ||
        flag.color !== state.flags[index]?.color,
    );
  return changed ? { flags: { ...state, flags }, changed } : { flags: state, changed };
}

/** Each flag by its market's `marketKey`, for drawing and filtering rows. */
export function marketFlagsMap(state: MarketFlags): ReadonlyMap<string, WatchlistFlag> {
  const map = new Map<string, WatchlistFlag>();
  for (const entry of state.flags) {
    const key = marketKey(entry.market);
    if (!map.has(key)) {
      map.set(key, entry.color);
    }
  }
  return map;
}
