// Ported from DegenView src/service/market/live/mod.rs (`LiveInbox`, `INBOX_CAPACITY`)
// (GPL-3.0-only).
// Latest-wins inbox keyed by `(openTime, symbol)` so unread streams stay bounded and drain oldest
// bar first.
import type { Candle } from '@md/protocol/base';

/** The most bars the inbox retains before evicting the oldest (`live::INBOX_CAPACITY`). */
export const INBOX_CAPACITY = 4_096;

interface InboxEntry {
  readonly openTime: number;
  readonly symbol: string;
  candle: Candle;
}

/**
 * Latest update of each `(openTime, symbol)` pair received from a kline stream.
 * Draining returns entries ordered by ascending `openTime`, breaking ties lexicographically by
 * `symbol`, matching Rust's `BTreeMap<(i64, String), Kline>`.
 */
export class LiveInbox {
  readonly #capacity: number;
  readonly #entries = new Map<string, InboxEntry>();

  constructor(capacity: number = INBOX_CAPACITY) {
    this.#capacity = Math.max(1, capacity);
  }

  /** Number of distinct `(openTime, symbol)` bars currently queued. */
  get size(): number {
    return this.#entries.size;
  }

  /** Records `candle` for `symbol`, replacing any earlier update of the same `(openTime, symbol)`. */
  push(symbol: string, candle: Candle): void {
    const key = `${candle.openTime}\u0000${symbol}`;
    const existing = this.#entries.get(key);
    if (existing !== undefined) {
      existing.candle = { ...candle };
      return;
    }
    this.#entries.set(key, {
      openTime: candle.openTime,
      symbol,
      candle: { ...candle },
    });
    while (this.#entries.size > this.#capacity) {
      const oldestKey = this.#findOldestKey();
      if (oldestKey === undefined) break;
      this.#entries.delete(oldestKey);
    }
  }

  /** Empties the inbox and returns every queued `(symbol, candle)` oldest bar first. */
  drain(): Array<{ readonly symbol: string; readonly candle: Candle }> {
    if (this.#entries.size === 0) return [];
    const sorted = [...this.#entries.values()].sort(compareEntries);
    this.#entries.clear();
    return sorted.map((entry) => ({ symbol: entry.symbol, candle: entry.candle }));
  }

  #findOldestKey(): string | undefined {
    let oldestKey: string | undefined;
    let oldestEntry: InboxEntry | undefined;
    for (const [key, entry] of this.#entries) {
      if (oldestEntry === undefined || compareEntries(entry, oldestEntry) < 0) {
        oldestEntry = entry;
        oldestKey = key;
      }
    }
    return oldestKey;
  }
}

function compareEntries(a: InboxEntry, b: InboxEntry): number {
  if (a.openTime !== b.openTime) return a.openTime - b.openTime;
  if (a.symbol < b.symbol) return -1;
  if (a.symbol > b.symbol) return 1;
  return 0;
}
