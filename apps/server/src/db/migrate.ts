// Schema versions, kept in SQLite's `user_version`. DegenView has none: its schema is created
// idempotently and payloads evolve through serde defaults. Here a database file outlives many
// releases of a server, so each schema change is one numbered step, applied once, in order.
import type { Database } from './sqlite.ts';
import { sqliteFailure } from './sqlite.ts';

/**
 * One step of a database's schema: version `n` turns a database at `n - 1` into one at `n`. The
 * versions of a list run 1, 2, 3, … without gaps. A step is never edited once released; a change
 * is a new step.
 */
export interface Migration {
  readonly version: number;
  readonly up: (database: Database) => void;
}

/** Why a database could not be brought to the current schema. */
export type MigrationFailure =
  | {
      /** The file was written by a newer release, whose schema this one does not know. */
      readonly kind: 'newer_schema';
      readonly version: number;
      readonly latest: number;
    }
  | {
      /** A step failed; it was rolled back and the database is at the version before it. */
      readonly kind: 'migration_failed';
      readonly version: number;
      readonly detail: string;
    };

/** The schema versions a database went through: `from` before, `to` now. */
export interface Migrated {
  readonly from: number;
  readonly to: number;
}

/** The schema version a database is at: 0 for a new file. */
export function schemaVersion(database: Database): number {
  return Number(database.get('PRAGMA user_version')?.user_version ?? 0);
}

/**
 * Brings `database` to the last version of `migrations`, each step in its own transaction with
 * the version it reaches, so a crash or a failing step leaves the database at a version it really
 * is at.
 */
export function migrate(
  database: Database,
  migrations: readonly Migration[],
):
  | { readonly ok: true; readonly value: Migrated }
  | { readonly ok: false; readonly error: MigrationFailure } {
  const from = schemaVersion(database);
  const latest = migrations.at(-1)?.version ?? 0;
  if (from > latest) return { ok: false, error: { kind: 'newer_schema', version: from, latest } };
  for (const migration of migrations) {
    if (migration.version <= from) continue;
    try {
      database.transaction(() => {
        migration.up(database);
        database.exec(`PRAGMA user_version = ${migration.version}`);
      });
    } catch (error) {
      const failure = sqliteFailure(error);
      if (failure === undefined) throw error;
      return {
        ok: false,
        error: { kind: 'migration_failed', version: migration.version, detail: failure.message },
      };
    }
  }
  return { ok: true, value: { from, to: Math.max(from, latest) } };
}
