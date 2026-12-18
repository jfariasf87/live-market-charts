// Ported from DegenView src/pine/runtime/support.rs (`SecurityDataProvider`) and
// src/pine/compiler/mod.rs (`LibraryResolver`) (GPL-3.0-only).
// The Pine engine as the chart, the editor and the server use it: the bridge over the wire
// operations, which resolves imports and `request.security` data itself.
import { z } from 'zod';
import type { OutputDelta } from './delta.ts';
import {
  type CreateResult,
  type FeedId,
  type InstanceId,
  type InstanceSpec,
  RunOutput,
  type SecurityRequest,
  type StyleRow,
} from './engine.ts';
import type { BuiltinCatalog, CompileResult, InputValues } from './program.ts';
import type { LibraryPath } from './source.ts';
import type { SymbolInfo } from './symbol.ts';

/** Ours: why the bridge could not run an instance; a script's own errors are diagnostics. */
export const RUN_FAILURE_CODES = ['compile', 'trap', 'deadline', 'data-exhausted'] as const;
export const RunFailureCode = z.enum(RUN_FAILURE_CODES);
export type RunFailureCode = z.infer<typeof RunFailureCode>;

/**
 * What `PineEngine.run` answers: the run's output, or a failure. `compile`: the source no longer
 * compiles (an engine restarted after a trap re-creates its instances); `trap`: the engine
 * crashed; `deadline`: the run took too long and was stopped; `data-exhausted`: the script kept
 * asking for `request.*` series the host could not provide.
 */
export const RunResult = z.discriminatedUnion('kind', [
  RunOutput,
  z.object({
    /** Ours: nothing ran. */
    kind: z.literal('failed'),
    /** Ours: why, with a message for logs. */
    failure: z.object({
      /** Ours: what went wrong. */
      code: RunFailureCode,
      /** Ours: details for logs, not shown to the user. */
      message: z.string(),
    }),
  }),
]);
export type RunResult = z.infer<typeof RunResult>;

/**
 * How the bridge asks its host for a series `request.security` reads (DegenView's
 * `SecurityDataProvider`): the engine never fetches anything, the host decides what exists.
 */
export interface SecurityDataSource {
  /**
   * The closed candles of `request`, oldest first, as a bar block (`BarBlock`); `null` when the
   * host has nothing for it, which a `request.timeframe` of `null` always is. With a `span`, a
   * series of finer bars should reach back to the span's start (DegenView fetches at most
   * 60,000 base candles and keeps the newest).
   */
  candles(request: SecurityRequest): Promise<Float64Array | null>;
}

/** How the bridge resolves `import user/Name/version` (DegenView's `LibraryResolver`). */
export interface LibrarySource {
  /** The library's source, or `null` when no saved library answers to `path`. */
  source(path: LibraryPath): Promise<string | null>;
}

/**
 * The Pine engine behind the bridge. Imports are resolved through a `LibrarySource` and
 * `needs_data` answers through a `SecurityDataSource` inside the bridge, so callers never see
 * them; feeds and instances are named by the caller.
 */
export interface PineEngine {
  /** The builtin names for completion. */
  catalog(): Promise<BuiltinCatalog>;
  /** Compiles `source` with its imports: diagnostics, declaration, inputs and alert calls. */
  compile(source: string): Promise<CompileResult>;
  /** Which inputs the user can change while the inputs hold `values`, by input id. */
  inputActivity(source: string, values: InputValues): Promise<Record<string, boolean>>;
  /** Creates feed `feed` over `symbol` with `bars` (a bar block). */
  createFeed(
    feed: FeedId,
    symbol: SymbolInfo,
    bars: Float64Array,
    o?: { barSeconds?: number },
  ): Promise<void>;
  /** Replaces the feed's bars from index `from` on with `bars`. */
  spliceFeed(feed: FeedId, from: number, bars: Float64Array): Promise<void>;
  /** Adds older `bars` before the feed's first. */
  prependFeed(feed: FeedId, bars: Float64Array): Promise<void>;
  /** Drops a feed and the instances on it. */
  dropFeed(feed: FeedId): Promise<void>;
  /** Creates instance `id`; it runs on `run`. */
  createInstance(id: InstanceId, spec: InstanceSpec): Promise<CreateResult>;
  /** Brings the instance up to its feed. An omitted `visibleRange` keeps the last one. */
  run(
    id: InstanceId,
    o: { nowMs: number; visibleRange?: [number, number] | null },
  ): Promise<RunResult>;
  /** Replaces the instance's style choices; answers the whole restyled output. */
  setStyle(id: InstanceId, overrides: Record<string, string>): Promise<OutputDelta>;
  /** The Style section's rows for the instance's output. */
  styleRows(id: InstanceId): Promise<StyleRow[]>;
  /** Drops the instance. */
  dropInstance(id: InstanceId): Promise<void>;
}
