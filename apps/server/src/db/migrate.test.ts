import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { type Migration, migrate, schemaVersion } from './migrate.ts';
import { openDatabase } from './open.ts';
import { DATA_MIGRATIONS, DOCUMENT_TABLES } from './schema.ts';
import { openSqlite } from './sqlite.ts';
import { temporaryFolder } from './test/backends.ts';

function emptyDatabase() {
  const folder = temporaryFolder();
  return { db: folder.track(openSqlite(join(folder.dir, 'test.sqlite'))) };
}

const V1: Migration = {
  version: 1,
  up: (db) => db.exec('CREATE TABLE note (id TEXT PRIMARY KEY, text TEXT NOT NULL)'),
};
const V2: Migration = {
  version: 2,
  up: (db) => db.exec("ALTER TABLE note ADD COLUMN color TEXT NOT NULL DEFAULT 'gray'"),
};

describe('migrations', () => {
  it('bring a new database to the last version, each step once', () => {
    const { db } = emptyDatabase();
    expect(schemaVersion(db)).toBe(0);
    expect(migrate(db, [V1, V2])).toEqual({ ok: true, value: { from: 0, to: 2 } });
    expect(schemaVersion(db)).toBe(2);
    // Steps already applied are not run again: V1 would fail on the existing table.
    expect(migrate(db, [V1, V2])).toEqual({ ok: true, value: { from: 2, to: 2 } });
  });

  it('upgrade a database written by an older release, keeping its rows', () => {
    const { db } = emptyDatabase();
    expect(migrate(db, [V1]).ok).toBe(true);
    db.run("INSERT INTO note (id, text) VALUES ('n1', 'kept')");
    expect(migrate(db, [V1, V2])).toEqual({ ok: true, value: { from: 1, to: 2 } });
    expect(db.all('SELECT id, text, color FROM note')).toEqual([
      { id: 'n1', text: 'kept', color: 'gray' },
    ]);
  });

  it('roll back a failing step and stop at the version before it', () => {
    const { db } = emptyDatabase();
    const broken: Migration = {
      version: 2,
      up: (database) => {
        database.exec('CREATE TABLE half (id TEXT)');
        database.exec('INSERT INTO missing VALUES (1)');
      },
    };
    const never: Migration = {
      version: 3,
      up: (database) => database.exec('CREATE TABLE never (id TEXT)'),
    };
    expect(migrate(db, [V1, broken, never])).toEqual({
      ok: false,
      error: {
        kind: 'migration_failed',
        version: 2,
        detail: expect.stringMatching(/no such table: missing/),
      },
    });
    expect(schemaVersion(db)).toBe(1);
    const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
    expect(tables).toEqual(['note']);
  });

  it('refuse a database a newer release wrote', () => {
    const { db } = emptyDatabase();
    db.exec('PRAGMA user_version = 7');
    expect(migrate(db, [V1, V2])).toEqual({
      ok: false,
      error: { kind: 'newer_schema', version: 7, latest: 2 },
    });
  });

  it('number the data.sqlite steps 1, 2, 3… without gaps', () => {
    expect(DATA_MIGRATIONS.map((migration) => migration.version)).toEqual(
      DATA_MIGRATIONS.map((_, index) => index + 1),
    );
  });

  it('create every table the repositories use, and are logged when they run', () => {
    const folder = temporaryFolder();
    const path = join(folder.dir, 'data.sqlite');
    const logger = new RecordingLogger();
    const opened = openDatabase(path, DATA_MIGRATIONS, logger);
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    folder.track(opened.database);
    const tables = opened.database
      .all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .map((row) => row.name);
    expect(tables.toSorted()).toEqual(
      [
        ...DOCUMENT_TABLES,
        'setting',
        'drawing',
        'session',
        'alert_event',
        'alert_claim',
        'webhook_delivery',
        'push_device',
        'paper_order',
        'paper_fill',
        'paper_trade',
        'paper_position',
        'portfolio_transaction',
        'portfolio_snapshot',
        'portfolio_history',
      ].toSorted(),
    );
    expect(schemaVersion(opened.database)).toBe(DATA_MIGRATIONS.length);
    expect(logger.entries).toEqual([
      {
        level: 'info',
        fields: { path, from: 0, to: DATA_MIGRATIONS.length },
        message: 'Database schema migrated',
      },
    ]);
  });
});
