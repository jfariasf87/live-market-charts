// Saved Pine data moved from DegenView's engine to PineTS (PT-11c, done in F-01). Two things change
// in what was saved before: a source that is one of the 29 DegenView scripts Live Market Charts
// shipped, unmodified, becomes the original that took its place (bundled indicator or demo, with
// the same input ids); and an instance's style keys (`<kind>.<id>.<attribute>`) move from
// DegenView's output ids to ours. An instance saved since carries `engine: 'pinets'` and is left as
// it is, so reading it again changes nothing.
import { DEGENVIEW_SCRIPTS } from './degenview.ts';
import { createMigration, type Migration } from './migrate.ts';
import type { OriginalSources } from './types.ts';

export type { Migration } from './migrate.ts';
export type { OriginalSources } from './types.ts';

/** The migration of every DegenView script Live Market Charts shipped to `originals`. */
export function degenviewMigration(originals: OriginalSources): Migration {
  return createMigration(DEGENVIEW_SCRIPTS, originals);
}
