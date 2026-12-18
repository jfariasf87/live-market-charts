import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openSqlite, SQLITE_CODES, sqliteFailure } from './sqlite.ts';
import { temporaryFolder } from './test/backends.ts';

function database() {
  const folder = temporaryFolder();
  const db = folder.track(openSqlite(join(folder.dir, 'test.sqlite')));
  db.exec('CREATE TABLE t (id TEXT PRIMARY KEY, v INTEGER NOT NULL) STRICT');
  return db;
}

const count = (db: ReturnType<typeof database>) => Number(db.get('SELECT COUNT(*) AS n FROM t')?.n);

describe('the SQLite adapter', () => {
  it('runs statements and reads rows by column, integers as numbers', () => {
    const db = database();
    expect(db.run('INSERT INTO t VALUES (?, ?)', 'a', 1)).toEqual({
      changes: 1,
      lastInsertRowid: 1,
    });
    db.run('INSERT INTO t VALUES (?, ?)', 'b', 2 ** 52);
    expect(db.all('SELECT id, v FROM t ORDER BY id')).toEqual([
      { id: 'a', v: 1 },
      { id: 'b', v: 2 ** 52 },
    ]);
    expect(db.get('SELECT v FROM t WHERE id = ?', 'missing')).toBeUndefined();
    expect(db.path).toMatch(/test\.sqlite$/);
  });

  it('iterates rows one at a time, and a stopped iteration leaves the database usable', () => {
    const db = database();
    for (const id of ['a', 'b', 'c']) db.run('INSERT INTO t VALUES (?, 0)', id);
    for (const row of db.iterate('SELECT id FROM t ORDER BY id')) {
      expect(row.id).toBe('a');
      break;
    }
    db.run('DELETE FROM t WHERE id = ?', 'a');
    expect([...db.iterate('SELECT id FROM t ORDER BY id')].map((row) => row.id)).toEqual([
      'b',
      'c',
    ]);
  });

  it('commits a transaction, and keeps nothing of one that throws', () => {
    const db = database();
    expect(db.transaction(() => db.run('INSERT INTO t VALUES (?, 1)', 'kept').changes)).toBe(1);
    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO t VALUES (?, 1)', 'gone');
        throw new Error('stop');
      }),
    ).toThrow('stop');
    expect(db.all('SELECT id FROM t')).toEqual([{ id: 'kept' }]);
  });

  it('keeps nothing of a transaction whose result it is told not to keep', () => {
    const db = database();
    const result = db.transaction(
      () => {
        db.run('INSERT INTO t VALUES (?, 1)', 'refused');
        return 'refused';
      },
      (answer) => answer !== 'refused',
    );
    expect(result).toBe('refused');
    expect(count(db)).toBe(0);
  });

  it('nests transactions as savepoints: an inner one undone leaves the outer one', () => {
    const db = database();
    db.transaction(() => {
      db.run('INSERT INTO t VALUES (?, 1)', 'outer');
      db.transaction(
        () => db.run('INSERT INTO t VALUES (?, 1)', 'inner'),
        () => false,
      );
      expect(() =>
        db.transaction(() => {
          db.run('INSERT INTO t VALUES (?, 1)', 'thrown');
          throw new Error('inner');
        }),
      ).toThrow('inner');
    });
    expect(db.all('SELECT id FROM t')).toEqual([{ id: 'outer' }]);
    db.transaction(
      () => db.transaction(() => db.run('INSERT INTO t VALUES (?, 1)', 'released')),
      () => false,
    );
    expect(count(db)).toBe(1);
  });

  it('says what SQLite refused, by its primary code, and nothing for other errors', () => {
    const db = database();
    db.run('INSERT INTO t VALUES (?, 1)', 'a');
    let constraint: unknown;
    try {
      db.run('INSERT INTO t VALUES (?, 1)', 'a');
    } catch (error) {
      constraint = error;
    }
    expect(sqliteFailure(constraint)).toEqual({
      code: 19,
      message: expect.stringMatching(/UNIQUE constraint failed/),
    });
    db.exec('PRAGMA query_only = 1');
    let readonly: unknown;
    try {
      db.run('INSERT INTO t VALUES (?, 1)', 'b');
    } catch (error) {
      readonly = error;
    }
    expect(sqliteFailure(readonly)?.code).toBe(8);
    expect(sqliteFailure(new Error('not SQLite'))).toBeUndefined();
    expect(sqliteFailure('text')).toBeUndefined();
    expect(SQLITE_CODES).toEqual({ corrupt: 11, notADatabase: 26 });
  });

  it('closes once, however often it is asked', () => {
    const db = database();
    db.close();
    expect(() => db.close()).not.toThrow();
  });
});
