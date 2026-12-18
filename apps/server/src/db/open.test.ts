import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { openCandleCache } from './cache.ts';
import type { Migration } from './migrate.ts';
import { BUSY_TIMEOUT_MS } from './open.ts';
import { DATA_MIGRATIONS } from './schema.ts';
import { dataFiles, openDataStore } from './store.ts';
import { temporaryFolder } from './test/backends.ts';
import { script, value } from './test/fixtures.ts';

const CANDLES: readonly Migration[] = [
  {
    version: 1,
    up: (db) =>
      db.exec(`CREATE TABLE candle (
        source TEXT NOT NULL, symbol TEXT NOT NULL, base_tf TEXT NOT NULL, open_time INTEGER NOT NULL,
        payload TEXT NOT NULL, PRIMARY KEY (source, symbol, base_tf, open_time)
      ) STRICT`),
  },
];

/** Overwrites a page in the middle of the file, as a failing disk would. */
function damage(path: string): void {
  const bytes = readFileSync(path);
  const page = Math.floor(statSync(path).size / 4096 / 2);
  bytes.fill(0xff, page * 4096, (page + 1) * 4096);
  writeFileSync(path, bytes);
}

describe('opening data.sqlite', () => {
  it('opens with WAL, synchronous NORMAL, a busy timeout and foreign keys, migrated', () => {
    const folder = temporaryFolder();
    const files = dataFiles(join(folder.dir, 'data'));
    const opened = openDataStore(files.data, new RecordingLogger());
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    const { database } = folder.track(opened.store);
    expect(database.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' });
    expect(database.get('PRAGMA synchronous')).toEqual({ synchronous: 1 });
    expect(database.get('PRAGMA busy_timeout')).toEqual({ timeout: BUSY_TIMEOUT_MS });
    expect(database.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 });
    expect(database.get('PRAGMA user_version')).toEqual({ user_version: DATA_MIGRATIONS.length });
    expect(existsSync(files.data)).toBe(true);
  });

  it('keeps the data, the candle cache and the backups apart under the data folder', () => {
    const folder = temporaryFolder();
    const files = dataFiles(folder.dir);
    expect(files).toEqual({
      data: join(folder.dir, 'data.sqlite'),
      candles: join(folder.dir, 'cache', 'candles.sqlite'),
      backups: join(folder.dir, 'backups'),
    });
    const data = openDataStore(files.data, new RecordingLogger());
    const candles = openCandleCache(files.candles, CANDLES, new RecordingLogger());
    if (!data.ok || !candles.ok) throw new Error('not opened');
    folder.track(data.store);
    folder.track(candles.database);
    expect(candles.database.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' });
    const tables = (db: typeof candles.database) =>
      db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name);
    expect(tables(candles.database)).toEqual(['candle']);
    expect(tables(data.store.database)).not.toContain('candle');
  });

  it('checks the file whole at boot and refuses one with damage', () => {
    const folder = temporaryFolder();
    const path = join(folder.dir, 'data.sqlite');
    const first = openDataStore(path, new RecordingLogger());
    if (!first.ok) throw new Error('not opened');
    for (let index = 0; index < 300; index += 1) {
      value(first.store.scripts.insert({ ...script, name: `Script ${index}` }));
    }
    first.store.close();
    damage(path);
    const reopened = openDataStore(path, new RecordingLogger());
    if (reopened.ok) folder.track(reopened.store);
    expect(reopened.ok).toBe(false);
    expect(reopened.ok ? undefined : reopened.error).toEqual({
      kind: 'corrupt',
      detail: expect.any(String),
    });
  });

  it('refuses a file that is not a database, and leaves it as it was', () => {
    const folder = temporaryFolder();
    const path = join(folder.dir, 'data.sqlite');
    writeFileSync(path, 'these are not the pages of a database, whatever the name says');
    expect(openDataStore(path, new RecordingLogger())).toEqual({
      ok: false,
      error: { kind: 'corrupt', detail: expect.stringMatching(/not a database/) },
    });
    expect(readFileSync(path, 'utf8')).toMatch(/^these are not/);
  });

  it('refuses a database a newer release wrote', () => {
    const folder = temporaryFolder();
    const path = join(folder.dir, 'data.sqlite');
    const first = openDataStore(path, new RecordingLogger());
    if (!first.ok) throw new Error('not opened');
    first.store.database.exec('PRAGMA user_version = 99');
    first.store.close();
    expect(openDataStore(path, new RecordingLogger())).toEqual({
      ok: false,
      error: { kind: 'newer_schema', version: 99, latest: DATA_MIGRATIONS.length },
    });
  });

  it('says when the file cannot be opened at all', () => {
    const folder = temporaryFolder();
    const blocked = join(folder.dir, 'blocked');
    writeFileSync(blocked, 'a file where the folder should be');
    expect(openDataStore(join(blocked, 'data.sqlite'), new RecordingLogger())).toMatchObject({
      ok: false,
      error: { kind: 'unopenable' },
    });
  });
});

describe('opening the candle cache', () => {
  it('starts a damaged cache again empty', () => {
    const folder = temporaryFolder();
    const path = join(folder.dir, 'cache', 'candles.sqlite');
    const logger = new RecordingLogger();
    const first = openCandleCache(path, CANDLES, logger);
    if (!first.ok) throw new Error('not opened');
    for (let index = 0; index < 2000; index += 1) {
      first.database.run(
        "INSERT INTO candle VALUES ('binance', 'BTCUSDT', '1m', ?, '[1,2,0.5,1.5,10]')",
        index * 60_000,
      );
    }
    first.database.close();
    damage(path);
    const reopened = openCandleCache(path, CANDLES, logger);
    if (!reopened.ok) throw new Error(JSON.stringify(reopened.error));
    folder.track(reopened.database);
    expect(reopened.database.get('SELECT COUNT(*) AS count FROM candle')).toEqual({ count: 0 });
    expect(logger.entries.find((entry) => entry.level === 'warn')).toMatchObject({
      fields: { module: 'candle-cache', reason: { kind: 'corrupt' } },
      message: 'Candle cache unusable; starting it again empty',
    });
  });

  it('starts a cache a newer release wrote again empty', () => {
    const folder = temporaryFolder();
    const path = join(folder.dir, 'candles.sqlite');
    const first = openCandleCache(path, CANDLES, new RecordingLogger());
    if (!first.ok) throw new Error('not opened');
    first.database.exec('PRAGMA user_version = 5');
    first.database.close();
    const reopened = openCandleCache(path, CANDLES, new RecordingLogger());
    if (!reopened.ok) throw new Error(JSON.stringify(reopened.error));
    folder.track(reopened.database);
    expect(reopened.database.get('PRAGMA user_version')).toEqual({ user_version: 1 });
  });

  it('fails only when the cache cannot be opened at all, deleting nothing', () => {
    const folder = temporaryFolder();
    const path = join(folder.dir, 'candles.sqlite');
    mkdirSync(path);
    expect(openCandleCache(path, CANDLES, new RecordingLogger())).toMatchObject({
      ok: false,
      error: { kind: 'unopenable' },
    });
    expect(statSync(path).isDirectory()).toBe(true);
  });
});
