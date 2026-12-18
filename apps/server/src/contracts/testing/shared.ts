// What the in-memory doubles share: ids, copies, faults and newest-first pages.
import type { EntityId, MarketRef } from '@md/protocol/base';
import type { Draft, Page, PageRequest, Refusal, StorageFault } from '../store.ts';
import { refused } from '../store.ts';

/** Ids `<prefix>-1`, `<prefix>-2`, …: deterministic, so tests can name what a double stored. */
export class IdSequence {
  readonly #prefix: string;
  #next = 1;

  constructor(prefix: string) {
    this.#prefix = prefix;
  }

  next(): EntityId {
    const id = `${this.#prefix}-${this.#next}`;
    this.#next += 1;
    return id;
  }
}

/** A deep copy: what a double stores or hands out is never shared with its caller. */
export function copy<T>(value: T): T {
  return structuredClone(value);
}

/** A draft stored as a document: a copy of it under `id` at `revision`. */
export function stamp<T>(draft: Draft<T>, id: EntityId, revision: number): T {
  return { ...copy(draft), id, revision } as unknown as T;
}

/** The refusal a double gives every write while a fault is set. */
export function unavailable(reason: StorageFault): {
  readonly ok: false;
  readonly error: Extract<Refusal, { code: 'storage_unavailable' }>;
} {
  return refused({ code: 'storage_unavailable', reason });
}

/** A market's identity as the doubles match it: source and symbol exactly as given. */
export function marketKey(market: MarketRef): string {
  return `${market.source}\u0000${market.symbol}`;
}

/** An item of a newest-first list: when it happened, and the order it was stored in. */
export interface Sequenced<T> {
  readonly at: number;
  readonly seq: number;
  readonly item: T;
}

const CURSOR = /^(\d+)\.(\d+)$/;

/**
 * One page of `rows`, newest first (by `at`, then by `seq`). The cursor names the last item handed
 * out, so items stored later never shift the pages after it.
 */
export function pageOf<T>(rows: readonly Sequenced<T>[], request: PageRequest): Page<T> {
  const newest = rows.toSorted((a, b) => b.at - a.at || b.seq - a.seq);
  let start = 0;
  if (request.cursor !== undefined) {
    const match = CURSOR.exec(request.cursor);
    if (match === null) return { items: [] };
    const at = Number(match[1]);
    const seq = Number(match[2]);
    start = newest.findIndex((row) => row.at < at || (row.at === at && row.seq < seq));
    if (start === -1) return { items: [] };
  }
  const limit = Math.max(1, Math.floor(request.limit));
  const slice = newest.slice(start, start + limit);
  const last = slice.at(-1);
  const items = slice.map((row) => copy(row.item));
  return last !== undefined && start + limit < newest.length
    ? { items, nextCursor: `${last.at}.${last.seq}` }
    : { items };
}
