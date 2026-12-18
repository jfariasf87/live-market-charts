// A `DocumentStore` over one document table, and the repositories that are nothing more: layouts
// and alerts. A document table is DegenView's (`store::Store::documents`, `replace_documents`):
// rows of `id/position/payload`, read in position order, here with the revision beside them.
import { PineAlert, PriceAlert } from '@md/protocol/alert';
import type { EntityId, Revision } from '@md/protocol/base';
import { Layout } from '@md/protocol/layout';
import type { ZodType } from 'zod';
import type { AlertRepository } from '../contracts/repositories/alerts.ts';
import type { LayoutRepository } from '../contracts/repositories/layouts.ts';
import type {
  DocumentStore,
  Draft,
  Stored,
  StoreResult,
  Unrevisioned,
} from '../contracts/store.ts';
import { ok, refused } from '../contracts/store.ts';
import {
  type Context,
  checked,
  copyOf,
  newId,
  payloadOf,
  recordOf,
  unavailable,
  write,
} from './rows.ts';
import type { DocumentTable } from './schema.ts';
import type { SqlRow } from './sqlite.ts';

/** A document's stored row: its id, and the document when this version can read it. */
export interface DocumentRow<T> {
  readonly id: EntityId;
  readonly revision: Revision;
  readonly document: T | undefined;
}

/**
 * The documents of one table. A row this version cannot read (not JSON, or refused by `schema`)
 * is left out of reads and kept: while the table holds one, every write is refused with
 * `unreadable`, as DegenView's `replace_documents` refuses to rewrite such a collection. A
 * document is checked against `schema` before it is written, so this version never stores one it
 * could not read back.
 */
export class SqliteDocumentStore<T extends Stored> implements DocumentStore<T> {
  protected readonly context: Context;
  protected readonly table: DocumentTable;
  readonly #schema: ZodType;

  constructor(context: Context, table: DocumentTable, schema: ZodType) {
    this.context = context;
    this.table = table;
    this.#schema = schema;
  }

  list(): T[] {
    return this.rows().flatMap((row) => (row.document === undefined ? [] : [row.document]));
  }

  get(id: EntityId): T | undefined {
    return this.row(id)?.document;
  }

  insert(draft: Draft<T>): StoreResult<T> {
    return write(this.context, `${this.table}.insert`, () =>
      this.holdsUnreadable() ? unavailable('unreadable') : this.insertRow(draft),
    );
  }

  update(
    document: Unrevisioned<T>,
    basedOn: Revision,
  ): StoreResult<T, 'not_found' | 'revision_conflict'> {
    return write(this.context, `${this.table}.update`, () => {
      if (this.holdsUnreadable()) return unavailable('unreadable');
      const held = this.revisionOf(document.id);
      if (held === undefined) return refused({ code: 'not_found' });
      if (held !== basedOn) return refused({ code: 'revision_conflict', revision: held });
      return this.updateRow(document, held + 1);
    });
  }

  remove(id: EntityId, basedOn: Revision): StoreResult<void, 'not_found' | 'revision_conflict'> {
    return write(this.context, `${this.table}.remove`, () => {
      if (this.holdsUnreadable()) return unavailable('unreadable');
      const held = this.revisionOf(id);
      if (held === undefined) return refused({ code: 'not_found' });
      if (held !== basedOn) return refused({ code: 'revision_conflict', revision: held });
      this.context.database.run(`DELETE FROM ${this.table} WHERE id = ?`, id);
      return ok(undefined);
    });
  }

  /** Every row in position order, readable or not. */
  protected rows(): DocumentRow<T>[] {
    return this.context.database
      .all(`SELECT id, revision, payload FROM ${this.table} ORDER BY position`)
      .map((row) => this.decode(row));
  }

  protected row(id: EntityId): DocumentRow<T> | undefined {
    const row = this.context.database.get(
      `SELECT id, revision, payload FROM ${this.table} WHERE id = ?`,
      id,
    );
    return row === undefined ? undefined : this.decode(row);
  }

  /** Whether the collection holds a row this version cannot read, so no write may go ahead. */
  protected holdsUnreadable(): boolean {
    return this.rows().some((row) => row.document === undefined);
  }

  /** Stores `draft` last under a new id at revision 0. The caller has checked the collection. */
  protected insertRow(draft: Draft<T>): StoreResult<T> {
    const id = newId();
    const document = { ...draft, id, revision: 0 };
    const invalid = checked(this.context, this.table, this.#schema, document);
    if (invalid !== undefined) return invalid;
    const payload = payloadOf(document);
    this.context.database.run(
      `INSERT INTO ${this.table} (id, position, revision, payload)
       VALUES (?, (SELECT COALESCE(MAX(position), -1) + 1 FROM ${this.table}), 0, ?)`,
      id,
      payload,
    );
    return ok(copyOf<T>(payload, { id, revision: 0 }));
  }

  /** Writes `document` at `revision`. The caller has checked the collection and the revision. */
  protected updateRow(document: Unrevisioned<T>, revision: Revision): StoreResult<T> {
    const invalid = checked(this.context, this.table, this.#schema, { ...document, revision });
    if (invalid !== undefined) return invalid;
    const payload = payloadOf(document);
    this.context.database.run(
      `UPDATE ${this.table} SET revision = ?, payload = ? WHERE id = ?`,
      revision,
      payload,
      document.id,
    );
    return ok(copyOf<T>(payload, { id: document.id, revision }));
  }

  protected revisionOf(id: EntityId): Revision | undefined {
    const row = this.context.database.get(`SELECT revision FROM ${this.table} WHERE id = ?`, id);
    return row === undefined ? undefined : Number(row.revision);
  }

  protected decode(row: SqlRow): DocumentRow<T> {
    const id = String(row.id);
    const revision = Number(row.revision);
    return { id, revision, document: recordOf<T>(this.#schema, row.payload, { id, revision }) };
  }
}

/** Saved layouts (DegenView's `saved_view` document table). */
export class SqliteLayoutRepository
  extends SqliteDocumentStore<Layout>
  implements LayoutRepository
{
  constructor(context: Context) {
    super(context, 'saved_view', Layout);
  }
}

/** Price alerts and Pine alerts, each in its own document table. */
export class SqliteAlertRepository implements AlertRepository {
  readonly price: SqliteDocumentStore<PriceAlert>;
  readonly pine: SqliteDocumentStore<PineAlert>;

  constructor(context: Context) {
    this.price = new SqliteDocumentStore<PriceAlert>(context, 'price_alert', PriceAlert);
    this.pine = new SqliteDocumentStore<PineAlert>(context, 'pine_alert_subscription', PineAlert);
  }
}
