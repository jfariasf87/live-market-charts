// Opening a database file: its folder, the connection settings, a check of the whole file, then
// its migrations. DegenView opens with WAL and a 5 s busy timeout (`Store::open`); a server that
// runs for months also checks the file at boot, so damage is found before anything is written.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from '../contracts/logger.ts';
import { type Migration, type MigrationFailure, migrate } from './migrate.ts';
import { type Database, openSqlite, SQLITE_CODES, sqliteFailure } from './sqlite.ts';

/** How long a statement waits for a lock another connection holds (DegenView's 5 s). */
export const BUSY_TIMEOUT_MS = 5_000;

/** Why a database file could not be opened. */
export type OpenFailure =
  | {
      /** The folder could not be made or the file not opened: permissions, a missing volume. */
      readonly kind: 'unopenable';
      readonly detail: string;
    }
  | {
      /** The file is not a database, or `integrity_check` found damage in it. */
      readonly kind: 'corrupt';
      readonly detail: string;
    }
  | MigrationFailure;

export type Opened =
  | { readonly ok: true; readonly database: Database }
  | { readonly ok: false; readonly error: OpenFailure };

/** Damage `integrity_check` reports, at most this many lines of it. */
const REPORTED_PROBLEMS = 5;

function failed(error: OpenFailure): Opened {
  return { ok: false, error };
}

/** What `error` means when it happens while opening: damage, or a file that cannot be used. */
function openFailure(error: unknown): OpenFailure {
  const failure = sqliteFailure(error);
  if (failure === undefined) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      return { kind: 'unopenable', detail: error.message };
    }
    throw error;
  }
  const damaged =
    failure.code === SQLITE_CODES.corrupt || failure.code === SQLITE_CODES.notADatabase;
  return { kind: damaged ? 'corrupt' : 'unopenable', detail: failure.message };
}

/** Sets the connection up: WAL, `synchronous=NORMAL` (durable at checkpoints, safe in WAL). */
function configure(database: Database): OpenFailure | undefined {
  const mode = database.get('PRAGMA journal_mode = WAL')?.journal_mode;
  if (mode !== 'wal') {
    return { kind: 'unopenable', detail: `journal mode ${String(mode)} instead of WAL` };
  }
  database.exec('PRAGMA synchronous = NORMAL');
  database.exec('PRAGMA foreign_keys = ON');
  return undefined;
}

/** What `integrity_check` found wrong; nothing when the file is sound. */
function damage(database: Database): string | undefined {
  const lines = database
    .all(`PRAGMA integrity_check(${REPORTED_PROBLEMS})`)
    .map((row) => String(row.integrity_check));
  return lines.length === 1 && lines[0] === 'ok' ? undefined : lines.join('; ');
}

/**
 * Opens the database at `path`, making its folder and the file when missing, checks it whole
 * before anything writes to it, and brings it to the last of `migrations`. A failure closes what
 * was opened.
 */
export function openDatabase(
  path: string,
  migrations: readonly Migration[],
  logger: Logger,
): Opened {
  let database: Database;
  try {
    mkdirSync(dirname(path), { recursive: true });
    database = openSqlite(path);
  } catch (error) {
    return failed(openFailure(error));
  }
  let failure: OpenFailure | undefined;
  try {
    database.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    const problems = damage(database);
    failure = problems === undefined ? configure(database) : { kind: 'corrupt', detail: problems };
    if (failure === undefined) {
      const migrated = migrate(database, migrations);
      if (!migrated.ok) failure = migrated.error;
      else if (migrated.value.from !== migrated.value.to) {
        logger.info({ path, ...migrated.value }, 'Database schema migrated');
      }
    }
  } catch (error) {
    failure = openFailure(error);
  }
  if (failure !== undefined) {
    database.close();
    return failed(failure);
  }
  return { ok: true, database };
}
