// The REST routes of a market's drawings: read the set, and replace it with a revision check.
// The market travels in the query or the body, never in the path, since symbols may hold `/`.
import { z } from 'zod';
import { MarketRef, Revision } from '../base/index.ts';
import type { Known } from '../layout/known.ts';
import { defineRoutes } from '../route/index.ts';
import { refuseRepeatedDrawingIds } from './checks.ts';
import { MarketDrawings, StoredDrawing } from './drawing.ts';

/**
 * `PUT /drawings`: the market's whole set as it should be. `revision` is the one the client read
 * (0 for a market it never saw drawings on); a set written since is not overwritten (409
 * `revision_conflict`), and the client applies its commands again to the newer set.
 */
export const ReplaceDrawingsBody = z
  .looseObject({
    market: MarketRef,
    revision: Revision,
    /**
     * Bottom first, rows a newer version wrote written back as they were read. An empty list
     * removes every drawing of the market.
     */
    drawings: z.array(StoredDrawing),
  })
  .superRefine((body, ctx) =>
    refuseRepeatedDrawingIds(
      body.drawings.map((row) => row.id),
      ctx,
      (index) => ['drawings', index, 'id'],
    ),
  );
export type ReplaceDrawingsBody = Known<z.infer<typeof ReplaceDrawingsBody>>;

export const routes = defineRoutes({
  /** The drawings of the market in the query; a market nobody drew on is an empty set. */
  getDrawings: { method: 'GET', path: '/drawings', query: MarketRef, response: MarketDrawings },
  /** Replaces a market's drawings; the response carries the new revision. */
  replaceDrawings: {
    method: 'PUT',
    path: '/drawings',
    body: ReplaceDrawingsBody,
    response: MarketDrawings,
  },
});
