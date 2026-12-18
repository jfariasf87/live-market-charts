// Ported from DegenView src/pine/compiler/program.rs (`VisualOutput`) and
// src/pine/runtime/execution.rs (`ExecutionUpdate`) (GPL-3.0-only).
// How an instance's output travels after the first run: as changes against the last output it
// emitted. Ours: DegenView hands the whole `VisualOutput` over on every update.
import { z } from 'zod';
import { Revision } from '../base/index.ts';
import {
  DRAWING_KINDS,
  DrawingUpsert,
  OutputId,
  PineOutputSnapshot,
  SERIES_KINDS,
  SeriesTail,
} from './outputs.ts';
import { StrategyDelta } from './strategy.ts';

/** Every kind of output a delta can add, replace or remove. */
export const OUTPUT_KINDS = [...SERIES_KINDS, ...DRAWING_KINDS] as const;
export const OutputKind = z.enum(OUTPUT_KINDS);
export type OutputKind = z.infer<typeof OutputKind>;

/** One output, by kind and id: ids are unique within a kind only. */
export const OutputRef = z.object({
  /** Ours: the output's kind. */
  kind: OutputKind,
  /** The output's own `id` (`PlotOutput::id`, `LineOutput::id`, …). */
  id: OutputId,
});
export type OutputRef = z.infer<typeof OutputRef>;

/** A whole output, sent first, after a rebuild, a restyle, or when the reader lost its place. */
export const FullOutputDelta = z.object({
  /** Ours: the revision of the instance's output this delta brings the reader to. */
  rev: Revision,
  /** Ours: `null`, the delta needs no base. */
  base: z.null(),
  /** Ours: the whole output (`VisualOutput`). */
  full: PineOutputSnapshot,
});
export type FullOutputDelta = z.infer<typeof FullOutputDelta>;

const refKey = (ref: { kind: string; id: number }): string => `${ref.kind}:${ref.id}`;

/**
 * The changes from revision `base` to `rev`. A reader at `base` applies them in this order:
 * removals, series tails (each replaces its series' header and every channel from `from` on, so
 * the series ends up `from` plus the tail's length long), drawing upserts, then the strategy.
 * A delta that changes nothing keeps `rev` equal to `base`.
 */
export const ChangeOutputDelta = z
  .object({
    /** Ours: the revision this delta brings the reader to. */
    rev: Revision,
    /** Ours: the revision it applies to; a reader at any other one asks for a snapshot. */
    base: Revision,
    /** `VisualOutput::bar_count` after the changes. */
    barCount: z.int().min(0),
    /** Ours: series that are new or changed, each from its first changed bar. */
    series: z.array(SeriesTail),
    /** Ours: levels and drawing objects that are new or changed, whole. */
    drawings: z.array(DrawingUpsert),
    /** Ours: outputs of the base that are gone (a deleted drawing, one the cap pushed out). */
    removed: z.array(OutputRef),
    /** Ours: the strategy report's changes; `null` when it did not change or there is none. */
    strategy: StrategyDelta.nullable(),
  })
  .superRefine((delta, ctx) => {
    if (delta.rev < delta.base) {
      ctx.addIssue({ code: 'custom', path: ['rev'], message: 'rev comes before base' });
    }
    const empty =
      delta.series.length === 0 &&
      delta.drawings.length === 0 &&
      delta.removed.length === 0 &&
      delta.strategy === null;
    if (delta.rev === delta.base && !empty) {
      ctx.addIssue({
        code: 'custom',
        path: ['rev'],
        message: 'a delta that changes something moves to a new revision',
      });
    }
    const touched = new Set<string>();
    const entries = [
      ...delta.series.map((tail, index) => ({ ref: tail, path: ['series', index] })),
      ...delta.drawings.map((drawing, index) => ({ ref: drawing, path: ['drawings', index] })),
      ...delta.removed.map((ref, index) => ({ ref, path: ['removed', index] })),
    ];
    for (const { ref, path } of entries) {
      const key = refKey(ref);
      if (touched.has(key)) {
        ctx.addIssue({ code: 'custom', path, message: `${key} is changed twice` });
      }
      touched.add(key);
    }
  });
export type ChangeOutputDelta = z.infer<typeof ChangeOutputDelta>;

/** An instance's output: whole (`base` `null`, with `full`) or as changes against `base`. */
export const OutputDelta = z.union([FullOutputDelta, ChangeOutputDelta]);
export type OutputDelta = z.infer<typeof OutputDelta>;

/**
 * A JSON form with its per-bar channels decoded (see `CHANNEL_TYPES`): every `(number | null)[]`
 * becomes a `Float64Array` with NaN for `null`, every `boolean[]` a `Uint8Array` of 0 and 1;
 * text channels and everything that is not a channel stay as they are.
 */
export type Decoded<T> = {
  [K in keyof T]: T[K] extends readonly boolean[]
    ? Uint8Array
    : T[K] extends readonly (number | null)[]
      ? Float64Array
      : T[K];
};

/** A series tail with typed-array channels, as the bridge's output store holds it. */
export type DecodedSeriesTail = Decoded<SeriesTail>;

/** A strategy delta with its equity curve as a `Float64Array`. */
export type DecodedStrategyDelta = Decoded<StrategyDelta>;
