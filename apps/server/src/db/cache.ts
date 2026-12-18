// `cache/candles.sqlite`: a database apart from the user's data, since everything in it can be
// fetched again. Its tables are the candle service's (D-10) and the market catalogs (D-12), passed
// in as migrations. `@md/server/db/cache` exposes this file alone: the online site keeps nothing
// else of `db`.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from '../contracts/logger.ts';
import type { Migration } from './migrate.ts';
import { type Opened, openDatabase } from './open.ts';

export { CACHE_MIGRATIONS } from '../market/search/catalog.ts';

/** Where a data folder keeps the candle cache (`dataFiles(dir).candles`). */
export function candleCacheFile(dataDir: string): string {
  return join(dataDir, 'cache', 'candles.sqlite');
}

/** The file and the WAL and shared-memory files SQLite keeps beside it. */
function removeDatabaseFiles(path: string): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${path}${suffix}`, { force: true });
}

/**
 * Opens the candle cache at `path` with `migrations`. A cache that is damaged, that a newer release
 * wrote, or whose migration fails is deleted and made again empty: it is rebuilt from the providers
 * as charts ask for candles. Only a cache that cannot be opened at all is a failure.
 */
export function openCandleCache(
  path: string,
  migrations: readonly Migration[],
  logger: Logger,
): Opened {
  const log = logger.child({ module: 'candle-cache' });
  const opened = openDatabase(path, migrations, log);
  if (opened.ok || opened.error.kind === 'unopenable') return opened;
  log.warn({ path, reason: opened.error }, 'Candle cache unusable; starting it again empty');
  try {
    removeDatabaseFiles(path);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: { kind: 'unopenable', detail } };
  }
  return openDatabase(path, migrations, log);
}
