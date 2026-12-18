// The engines the parity harness compares, by name. Every factory is handed the same data sources,
// so two engines given one script differ only in how they run Pine. Since pine.wasm left (F-01) the
// registry holds the PineTS adapter alone: comparing it with itself checks that a run repeats.
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { LibrarySource, PineEngine, SecurityDataSource } from '@md/protocol/pine';

/** What every engine reads besides the chart's bars: `request.security` series and libraries. */
export interface EngineSources {
  readonly security: SecurityDataSource;
  readonly libraries: LibrarySource;
}

/** Makes a fresh engine; the harness makes one per script and side, so a crash stays with it. */
export type EngineFactory = (sources: EngineSources) => PineEngine;

export const ENGINES = {
  /** The PineTS adapter (PT-09), in this process. */
  pinets: (sources) => createPineTsEngine(sources),
} as const satisfies Readonly<Record<string, EngineFactory>>;

export type EngineName = keyof typeof ENGINES;

/** Whether `name` is an engine of the registry. */
export function isEngineName(name: string): name is EngineName {
  return Object.hasOwn(ENGINES, name);
}
