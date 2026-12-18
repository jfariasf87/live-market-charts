// The ids of what a layout holds. DegenView numbers them per parent (`u64`); here the client that
// creates one picks it (a random id), so two devices editing one layout never mint the same.
import { z } from 'zod';

/** An id unique within its parent: a layout's charts, a chart's scripts or compared markets. */
export const LocalId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Use 1 to 64 letters, digits, "-" or "_".');
export type LocalId = z.infer<typeof LocalId>;

/** A chart's id, unique within its layout; the grid's columns list charts by it. */
export const ChartId = LocalId;
export type ChartId = z.infer<typeof ChartId>;

/** A Pine instance's id, unique within its chart; script panes and alerts name an instance by it. */
export const PineInstanceId = LocalId;
export type PineInstanceId = z.infer<typeof PineInstanceId>;

/**
 * A compared market's id, unique within its chart. Assigned once and never changed; it is not an
 * index. It also names the scale group of the overlays that share its own scale.
 */
export const OverlayId = LocalId;
export type OverlayId = z.infer<typeof OverlayId>;
