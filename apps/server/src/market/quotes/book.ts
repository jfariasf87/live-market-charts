// Ported from DegenView src/service/watchlist_quotes/book.rs (GPL-3.0-only).
// The latest quote of every market the quotes service holds, by `marketKey`. Nothing here is
// stored. A write that changes nothing is not a change, so a listener hears only real moves.
import type { Quote } from '@md/protocol/market';

/** Whether two quotes say the same thing (`WatchlistQuote`'s `PartialEq`), field by field. */
export function sameQuote(a: Quote, b: Quote): boolean {
  return (
    a.market.source === b.market.source &&
    a.market.symbol === b.market.symbol &&
    a.freshness === b.freshness &&
    a.last === b.last &&
    a.change === b.change &&
    a.changePercent === b.changePercent &&
    a.reference?.kind === b.reference?.kind &&
    a.reference?.price === b.reference?.price &&
    a.reference?.time === b.reference?.time &&
    a.volume24h === b.volume24h &&
    a.volumeUnit === b.volumeUnit &&
    a.time === b.time &&
    a.note === b.note
  );
}

/** Latest quotes by `marketKey` (`WatchlistQuoteBook`). */
export class QuoteBook {
  readonly #quotes = new Map<string, Quote>();
  readonly #onChange: ((changed: readonly Quote[]) => void) | undefined;
  #revision = 0;

  /** `onChange` hears every quote that changed, once per write. */
  constructor(onChange?: (changed: readonly Quote[]) => void) {
    this.#onChange = onChange;
  }

  get(key: string): Quote | undefined {
    return this.#quotes.get(key);
  }

  /** Moves whenever any quote changes, so a sorted list knows when to sort again. */
  get revision(): number {
    return this.#revision;
  }

  /** Forgets quotes nobody asks for any more. Returns whether any was held. */
  remove(keys: readonly string[]): boolean {
    let changed = false;
    for (const key of keys) changed = this.#quotes.delete(key) || changed;
    if (changed) this.#revision += 1;
    return changed;
  }

  /** Replaces the quotes of `updates`' keys; an unchanged quote is no change. Returns whether any changed. */
  apply(updates: ReadonlyMap<string, Quote>): boolean {
    const changed: Quote[] = [];
    for (const [key, quote] of updates) {
      const held = this.#quotes.get(key);
      if (held !== undefined && sameQuote(held, quote)) continue;
      this.#quotes.set(key, quote);
      changed.push(quote);
    }
    if (changed.length === 0) return false;
    this.#revision += 1;
    this.#onChange?.(changed);
    return true;
  }
}
