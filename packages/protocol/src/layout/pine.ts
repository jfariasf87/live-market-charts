// Ported from DegenView src/model/pine/instance.rs (GPL-3.0-only).
// A Pine script applied to a chart. A chart holds several, in order, each with its own inputs and
// visibility, so one script can run twice with different settings.
import { z } from 'zod';
import { EntityId, StoredInput } from '../base/index.ts';
import { PineSource, StyleOverrides } from '../pine/index.ts';
import { PineInstanceId } from './ids.ts';
import type { Known } from './known.ts';

/**
 * A bundled indicator's id, stable for ever (`BundledIndicator::id`, kebab-case such as
 * `ichimoku-cloud`): charts and favourites refer to it, so one is never renamed or reused.
 */
export const BundledIndicatorId = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'A bundled indicator id is kebab-case.');
export type BundledIndicatorId = z.infer<typeof BundledIndicatorId>;

/**
 * Where an instance's script came from (DegenView's `script_id`, `builtin:<id>` for a bundled
 * one): an indicator shipped with the app, or a script of the user's library.
 */
export const PineScriptRef = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('bundled'), id: BundledIndicatorId }),
  z.looseObject({ kind: z.literal('library'), id: EntityId }),
]);
export type PineScriptRef = Known<z.infer<typeof PineScriptRef>>;

/**
 * The engine whose output ids an instance's style keys use. Instances saved before F-01 have no
 * `engine` and DegenView's ids; `@md/pine-bridge/migrate` moves them to this one's when read.
 */
export const PINE_ENGINE = 'pinets' as const;

/** Where an overlay script's visuals sit against the chart's own candles (`VisualOrder`). */
export const VISUAL_ORDERS = ['script', 'front', 'behind'] as const;
export const VisualOrder = z.enum(VISUAL_ORDERS);
export type VisualOrder = z.infer<typeof VisualOrder>;

/**
 * One Pine script on a chart (`PineInstance`). The source is stored with the instance, so a
 * restored chart runs without the library, and a library edit or a new release of a bundled
 * indicator never changes a chart that already has it. The instance list's order is the order of
 * the script panes.
 */
export const PineInstanceConfig = z.looseObject({
  id: PineInstanceId,
  /** The bundled indicator or library script it was added from; absent when it came from neither. */
  script: PineScriptRef.optional(),
  /** The script's name when it was added. */
  name: z.string().trim().min(1).max(200),
  /** The source snapshot the instance runs, within the engine's source limit. */
  source: PineSource.min(1),
  /** The user's input overrides by input id; an input without an entry runs at its default. */
  inputs: z.record(z.string().min(1).max(200), StoredInput),
  /** Whether its outputs are drawn; a hidden instance still runs. */
  visible: z.boolean(),
  /**
   * The user's style choices for the script's outputs, `<kind>.<outputId>.<attribute>` to value
   * (`plot.0.visible` → `false`, `plot.0.color` → `RRGGBBAA` hex, `plot.0.width` → an integer),
   * passed unchanged to the engine. An output without an entry is drawn as the script has it, and
   * a key that matches no output is ignored.
   */
  styleOverrides: StyleOverrides,
  /** The engine whose output ids the style keys use (`PINE_ENGINE`); absent, DegenView's. */
  engine: z.literal(PINE_ENGINE).optional(),
  visualOrder: VisualOrder,
  /** The script's pane is folded to its title strip. The script still runs: this is layout. */
  paneCollapsed: z.boolean(),
});
export type PineInstanceConfig = Known<z.infer<typeof PineInstanceConfig>>;
