// The SQLite driver, behind `Database`. This is the one file that imports `node:sqlite`: another
// synchronous driver (better-sqlite3) would replace this file and nothing else. Everything above it
// speaks plain SQL, pragmas included.
import { DatabaseSync, type StatementSync } from 'node:sqlite';

/** A value bound to a statement or read from a row. */
export type SqlValue = null | number | bigint | string | Uint8Array;

/** A row, by column name. Integers read as numbers. */
export type SqlRow = Readonly<Record<string, SqlValue>>;

/** What a write statement did. */
export interface RunResult {
  readonly changes: number;
  readonly lastInsertRowid: number;
}

/** An open database: statements, transactions and closing. Every call is synchronous. */
export interface Database {
  /** The file it was opened from. */
  readonly path: string;
  /** Runs one or more statements that return nothing. */
  exec(sql: string): void;
  run(sql: string, ...params: SqlValue[]): RunResult;
  get(sql: string, ...params: SqlValue[]): SqlRow | undefined;
  all(sql: string, ...params: SqlValue[]): SqlRow[];
  /** Rows one at a time, so a caller can stop early. */
  iterate(sql: string, ...params: SqlValue[]): IterableIterator<SqlRow>;
  /**
   * Runs `work` in a transaction (a savepoint when one is already open) and commits it when `keep`
   * accepts the result; otherwise, or when `work` throws, nothing it wrote stays.
   */
  transaction<T>(work: () => T, keep?: (result: T) => boolean): T;
  close(): void;
}

/** What the driver said when SQLite refused a statement. */
export interface SqliteFailure {
  /** SQLite's result code, extended codes reduced to their primary one (`SQLITE_FULL` is 13). */
  readonly code: number;
  readonly message: string;
}

/** SQLite's primary result codes the layer above tells apart. */
export const SQLITE_CODES = { corrupt: 11, notADatabase: 26 } as const;

/** The failure, when `error` is SQLite refusing a statement; nothing for any other error. */
export function sqliteFailure(error: unknown): SqliteFailure | undefined {
  if (!(error instanceof Error) || !('code' in error) || error.code !== 'ERR_SQLITE_ERROR') {
    return undefined;
  }
  const code = 'errcode' in error && typeof error.errcode === 'number' ? error.errcode & 0xff : 1;
  return { code, message: error.message };
}

function changes(result: {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}): RunResult {
  return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
}

class NodeDatabase implements Database {
  readonly path: string;
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();
  #depth = 0;

  constructor(path: string) {
    this.path = path;
    this.#db = new DatabaseSync(path);
  }

  exec(sql: string): void {
    this.#db.exec(sql);
  }

  run(sql: string, ...params: SqlValue[]): RunResult {
    return changes(this.#statement(sql).run(...params));
  }

  get(sql: string, ...params: SqlValue[]): SqlRow | undefined {
    return this.#statement(sql).get(...params);
  }

  all(sql: string, ...params: SqlValue[]): SqlRow[] {
    return this.#statement(sql).all(...params);
  }

  iterate(sql: string, ...params: SqlValue[]): IterableIterator<SqlRow> {
    // A statement of its own: a cached one would be reset by a nested call with the same SQL.
    return this.#db.prepare(sql).iterate(...params);
  }

  transaction<T>(work: () => T, keep: (result: T) => boolean = () => true): T {
    const depth = this.#depth;
    const savepoint = `level_${depth}`;
    this.#db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
    this.#depth = depth + 1;
    let result: T;
    try {
      result = work();
    } catch (error) {
      this.#depth = depth;
      this.#undo(depth, savepoint);
      throw error;
    }
    this.#depth = depth;
    if (!keep(result)) {
      this.#undo(depth, savepoint);
      return result;
    }
    try {
      this.#db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
    } catch (error) {
      this.#undo(depth, savepoint);
      throw error;
    }
    return result;
  }

  close(): void {
    this.#statements.clear();
    if (this.#db.isOpen) this.#db.close();
  }

  #statement(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (statement === undefined) {
      statement = this.#db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  /** Rolls back to where `depth` began, unless SQLite already rolled the transaction back. */
  #undo(depth: number, savepoint: string): void {
    if (!this.#db.isTransaction) return;
    if (depth === 0) {
      this.#db.exec('ROLLBACK');
    } else {
      this.#db.exec(`ROLLBACK TO ${savepoint}`);
      this.#db.exec(`RELEASE ${savepoint}`);
    }
  }
}

/** Opens (creating it when missing) the database file at `path`. Throws what the driver throws. */
export function openSqlite(path: string): Database {
  return new NodeDatabase(path);
}
