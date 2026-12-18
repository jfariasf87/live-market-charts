// What the SQLite repositories share: payload decoding, the write wrapper that turns SQLite's
// refusals into `storage_unavailable`, new ids, and newest-first pages.
import { randomUUID } from 'node:crypto';
import type { EntityId } from '@md/protocol/base';
import type { Cursor } from '@md/protocol/rest';
import type { ZodType } from 'zod';
import type { Logger } from '../contracts/logger.ts';
import type {
  Page,
  PageRequest,
  Refusal,
  RefusalCode,
  StorageFault,
  StoreResult,
} from '../contracts/store.ts';
import { refused } from '../contracts/store.ts';
import type { Database, SqlRow, SqlValue } from './sqlite.ts';
import { sqliteFailure } from './sqlite.ts';

/** What every repository is built on: the database and where it logs. */
export interface Context {
  readonly database: Database;
  readonly logger: Logger;
}

/** The refusals besides `storage_unavailable`, which every call can meet. */
type Code = Exclude<RefusalCode, 'storage_unavailable'>;

type Unavailable = {
  readonly ok: false;
  readonly error: Extract<Refusal, { code: 'storage_unavailable' }>;
};

/** Storage holds back the answer. */
export function unavailable(reason: StorageFault): Unavailable {
  return refused({ code: 'storage_unavailable', reason });
}

/** A new document id. */
export function newId(): EntityId {
  return randomUUID();
}

/** A row's JSON, or nothing when its text is not JSON. */
export function parseJson(text: SqlValue | undefined): unknown {
  if (typeof text !== 'string') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The value of a payload when this version can read it: JSON that `schema` accepts. The value is
 * handed out as stored, fields this version does not know included; the schema only decides.
 */
export function readable<T>(schema: ZodType, value: unknown): T | undefined {
  return value !== undefined && schema.safeParse(value).success ? (value as T) : undefined;
}

/** A JSON object's fields, or nothing for any other JSON. */
export function fields(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Columns a row keeps beside its payload: an id, a revision. */
type Columns = Readonly<Record<string, unknown>>;

/**
 * A payload row as this version reads it: its JSON object with `columns` set over it, when
 * `schema` accepts the result; nothing otherwise.
 */
export function recordOf<T>(
  schema: ZodType,
  payload: SqlValue | undefined,
  columns: Columns,
): T | undefined {
  const stored = fields(parseJson(payload));
  return stored === undefined ? undefined : readable<T>(schema, { ...stored, ...columns });
}

/** The JSON a record is stored as: everything but its id and revision, which are columns. */
export function payloadOf(record: object): string {
  const { id: _id, revision: _revision, ...payload } = record as Record<string, unknown>;
  return JSON.stringify(payload);
}

/** What was just written, as a fresh copy: a caller keeps nothing that is stored. */
export function copyOf<T>(payload: string, columns: Columns): T {
  return { ...(JSON.parse(payload) as object), ...columns } as T;
}

/**
 * Refuses a write of a document `schema` rejects: stored, it would be a row this version cannot
 * read, and the collection would refuse every later write. Services validate before they write,
 * so this is a bug; it is logged with what was wrong (paths and messages, never values).
 */
export function checked(
  context: Context,
  what: string,
  schema: ZodType,
  value: unknown,
): Unavailable | undefined {
  const result = schema.safeParse(value);
  if (result.success) return undefined;
  const issues = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  context.logger.error({ what, issues }, 'Refused to store a document this version cannot read');
  return unavailable('failed');
}

/**
 * Runs `work` as one transaction, kept only when it succeeds: a refusal or an error leaves nothing
 * of it. SQLite refusing a statement (a full disk, an I/O error, a lock held too long) answers
 * `storage_unavailable` with `failed`, and is logged.
 */
export function write<R extends StoreResult<unknown, Code>>(
  context: Context,
  what: string,
  work: () => R,
): R | Unavailable {
  try {
    return context.database.transaction(work, (result) => result.ok);
  } catch (error) {
    const failure = sqliteFailure(error);
    if (failure === undefined) throw error;
    context.logger.error(
      { what, code: failure.code, err: failure.message },
      'The database refused a write',
    );
    return unavailable('failed');
  }
}

/**
 * Runs a read that answers with a `StoreResult`, so SQLite refusing it answers
 * `storage_unavailable` with `failed` instead of throwing.
 */
export function read<R extends StoreResult<unknown, Code>>(
  context: Context,
  what: string,
  work: () => R,
): R | Unavailable {
  try {
    return work();
  } catch (error) {
    const failure = sqliteFailure(error);
    if (failure === undefined) throw error;
    context.logger.error(
      { what, code: failure.code, err: failure.message },
      'The database refused a read',
    );
    return unavailable('failed');
  }
}

/** A cursor: the `at` and `seq` of the last item a page handed out. */
const CURSOR = /^(\d{1,16})\.(\d{1,16})$/;

function cursorOf(row: SqlRow): Cursor {
  return `${Number(row.at)}.${Number(row.seq)}`;
}

/**
 * How a newest-first page treats a row it cannot read: an append-only history skips it, a list
 * the engine's state is part of refuses the page.
 */
export type UnreadableRows = 'skip' | 'refuse';

/**
 * One page of a newest-first list. `from` selects the rows (`seq`, `at` and what `decode` reads)
 * with a `WHERE` clause and its parameters; the cursor's condition and the order are added here.
 * Answers nothing when a row of the page cannot be read and `unreadable` is `refuse`.
 */
export function pageOf<T>(
  database: Database,
  from: { readonly sql: string; readonly params: readonly SqlValue[] },
  request: PageRequest,
  decode: (row: SqlRow) => T | undefined,
  unreadable: UnreadableRows,
): Page<T> | undefined {
  let sql = from.sql;
  const params = [...from.params];
  if (request.cursor !== undefined) {
    const match = CURSOR.exec(request.cursor);
    if (match === null) return { items: [] };
    const at = Number(match[1]);
    sql += ' AND (at < ? OR (at = ? AND seq < ?))';
    params.push(at, at, Number(match[2]));
  }
  sql += ' ORDER BY at DESC, seq DESC';
  const limit = Math.max(1, Math.floor(request.limit));
  const items: T[] = [];
  let last: SqlRow | undefined;
  for (const row of database.iterate(sql, ...params)) {
    if (last !== undefined && items.length === limit) {
      // One more row says there is a next page; skipped rows do not.
      if (unreadable === 'refuse' || decode(row) !== undefined) {
        return { items, nextCursor: cursorOf(last) };
      }
      continue;
    }
    const item = decode(row);
    if (item === undefined) {
      if (unreadable === 'refuse') return undefined;
      continue;
    }
    items.push(item);
    last = row;
  }
  return { items };
}
