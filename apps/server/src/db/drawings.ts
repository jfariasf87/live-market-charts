// Each market's drawings, one row per market (DegenView's `drawing` document table, one
// `MarketDrawings` set per market key).
import type { MarketRef, Revision } from '@md/protocol/base';
import { MarketDrawings } from '@md/protocol/drawing';
import type { DrawingRepository } from '../contracts/repositories/drawings.ts';
import type { StoreResult, Unrevisioned } from '../contracts/store.ts';
import { ok, refused } from '../contracts/store.ts';
import { type Context, checked, copyOf, payloadOf, recordOf, unavailable, write } from './rows.ts';

/** The row of a market's set: its source and symbol as given (the service passes core's key). */
export function drawingKey(market: MarketRef): string {
  return `${market.source}:${market.symbol}`;
}

/**
 * Each market's set is its own collection: a set this version cannot read reads as empty at the
 * revision it is at, and is never replaced (`unreadable`); other markets' sets are unaffected.
 * Drawings a newer version wrote inside a readable set are kept by the set's schema itself.
 */
export class SqliteDrawingRepository implements DrawingRepository {
  readonly #context: Context;

  constructor(context: Context) {
    this.#context = context;
  }

  get(market: MarketRef): MarketDrawings {
    const held = this.#held(market);
    if (held === undefined) return { market: { ...market }, revision: 0, drawings: [] };
    return held.set ?? { market: { ...market }, revision: held.revision, drawings: [] };
  }

  replace(
    set: Unrevisioned<MarketDrawings>,
    basedOn: Revision,
  ): StoreResult<MarketDrawings, 'revision_conflict'> {
    return write(this.#context, 'drawing.replace', () => {
      const held = this.#held(set.market);
      if (held !== undefined && held.set === undefined) return unavailable('unreadable');
      const revision = held?.revision ?? 0;
      if (revision !== basedOn) return refused({ code: 'revision_conflict', revision });
      const next = { ...set, revision: revision + 1 };
      const invalid = checked(this.#context, 'drawing', MarketDrawings, next);
      if (invalid !== undefined) return invalid;
      const payload = payloadOf(next);
      this.#context.database.run(
        `INSERT INTO drawing (id, revision, payload) VALUES (?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload`,
        drawingKey(set.market),
        next.revision,
        payload,
      );
      return ok(copyOf<MarketDrawings>(payload, { revision: next.revision }));
    });
  }

  /** The market's row: its revision, and its set when this version can read it. */
  #held(market: MarketRef): { revision: Revision; set: MarketDrawings | undefined } | undefined {
    const row = this.#context.database.get(
      'SELECT revision, payload FROM drawing WHERE id = ?',
      drawingKey(market),
    );
    if (row === undefined) return undefined;
    const revision = Number(row.revision);
    return { revision, set: recordOf<MarketDrawings>(MarketDrawings, row.payload, { revision }) };
  }
}
