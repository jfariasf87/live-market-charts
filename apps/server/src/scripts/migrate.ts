// Saved Pine data moved to PineTS when the server starts (PT-11c, done in F-01): the library's
// scripts and the Pine alerts trade an unmodified DegenView source for the original that took its
// place, and the saved layouts' chart scripts take PineTS's style ids as well. A document that
// changes is written back at the revision it was read at, so a client's write in between wins and
// the next start finishes the move; one already moved reads the same and is not written.
import { BUNDLED_SOURCES } from '@md/indicators/bundled';
import { DEMO_SCRIPTS } from '@md/indicators/demos';
import { degenviewMigration, type Migration } from '@md/pine-bridge/migrate';
import type { PineAlert } from '@md/protocol/alert';
import type { Layout } from '@md/protocol/layout';
import type { Script } from '@md/protocol/pine';
import type { Logger } from '../contracts/logger.ts';
import type { DocumentStore, Stored } from '../contracts/store.ts';

/** The move of DegenView's scripts to the originals this build ships. */
export const PINE_MIGRATION: Migration = degenviewMigration({
  bundled: BUNDLED_SOURCES,
  demos: DEMO_SCRIPTS,
});

/** The stores that keep Pine sources. */
export interface SavedPine {
  readonly scripts: DocumentStore<Script>;
  readonly pineAlerts: DocumentStore<PineAlert>;
  readonly layouts: DocumentStore<Layout>;
}

/** How many documents of each store were written back. */
export interface MovedPine {
  readonly scripts: number;
  readonly pineAlerts: number;
  readonly layouts: number;
}

function moveAll<T extends Stored>(
  store: DocumentStore<T>,
  move: (document: T) => T,
  logger: Logger | undefined,
): number {
  let moved = 0;
  for (const document of store.list()) {
    const next = move(document);
    if (next === document) continue;
    const { revision, ...unrevisioned } = next;
    const written = store.update(unrevisioned, revision);
    if (written.ok) moved += 1;
    else
      logger?.warn({ id: document.id, code: written.error.code }, 'Could not move a Pine source');
  }
  return moved;
}

/** Moves every saved Pine source and chart script to PineTS; see the file's header. */
export function moveSavedPine(saved: SavedPine, migration: Migration, logger?: Logger): MovedPine {
  const source = <T extends { readonly source: string }>(document: T): T => {
    const next = migration.migrateScriptSource(document.source);
    return next === document.source ? document : { ...document, source: next };
  };
  const layout = (document: Layout): Layout => {
    let changed = false;
    const charts = document.charts.map((chart) => {
      const pineInstances = chart.pineInstances.map((instance) => {
        const next = migration.migratePineInstance(instance);
        if (next !== instance) changed = true;
        return next;
      });
      return { ...chart, pineInstances };
    });
    return changed ? { ...document, charts } : document;
  };
  const moved = {
    scripts: moveAll(saved.scripts, source, logger),
    pineAlerts: moveAll(saved.pineAlerts, source, logger),
    layouts: moveAll(saved.layouts, layout, logger),
  };
  if (moved.scripts + moved.pineAlerts + moved.layouts > 0) {
    logger?.info(moved, 'Moved saved Pine scripts to PineTS');
  }
  return moved;
}
