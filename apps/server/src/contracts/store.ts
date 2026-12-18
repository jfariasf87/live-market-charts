// What every repository shares: the result of a read or a write, drafts, pages and sealed secrets.
//
// Repositories are synchronous, as `node:sqlite`'s `DatabaseSync` is. A read and the write it
// decides run in one step with nothing interleaved, so a keyed write (settings, flags) that reads
// the document and writes it back cannot lose another's change. Never await between the two.
import type { EntityId, Revision } from '@md/protocol/base';
import type { ErrorCode } from '@md/protocol/errors';
import type { Cursor } from '@md/protocol/rest';

/** A protocol `ErrorCode`, checked: a code the protocol does not have is a type error. */
type Code<C extends ErrorCode> = C;

/**
 * Why storage holds back a write's or a read's result.
 *
 * - `unreadable`: the collection holds a row this version cannot read, so nothing that would
 *   replace it is written (DegenView's `documents_strict` and `replace_documents`, and
 *   `WatchlistError::PersistenceUnavailable`), and a read that must be whole is refused;
 * - `failed`: the database refused the write (`WatchlistError::SaveFailed`): disk full, I/O.
 */
export type StorageFault = 'unreadable' | 'failed';

/**
 * Why a repository refused, with the protocol's codes. Each carries what the answer to the client
 * needs: a conflict says the revision held now, as a `revision_conflict` problem must.
 */
export type Refusal =
  | { readonly code: Code<'revision_conflict'>; readonly revision: Revision }
  | { readonly code: Code<'not_found'> }
  | { readonly code: Code<'storage_unavailable'>; readonly reason: StorageFault };

/** The codes a repository can refuse with. */
export type RefusalCode = Refusal['code'];

/**
 * The result of a repository call: the value, or why not, as a value (never thrown), as
 * DegenView's store mutations answer `Result<_, WatchlistError>`. Every write can meet
 * `storage_unavailable`; `C` lists the other refusals the call can give.
 */
export type StoreResult<T, C extends Exclude<RefusalCode, 'storage_unavailable'> = never> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: Extract<Refusal, { code: C | 'storage_unavailable' }> };

/** A successful result. */
export function ok<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value };
}

/** A refused result. */
export function refused<R extends Refusal>(error: R): { readonly ok: false; readonly error: R } {
  return { ok: false, error };
}

/**
 * A stored document: an id the repository assigned (DegenView's `Document::document_id`) and a
 * revision it raises on every write, ours, for the optimistic checks DegenView's single-process
 * app had no need of.
 */
export interface Stored {
  readonly id: EntityId;
  readonly revision: Revision;
}

/** A document as handed to an insert: the repository assigns its id and revision 0. */
export type Draft<T> = Omit<T, 'id' | 'revision'>;

/** A document as handed to an update: its id, and the revision it was read at goes beside it. */
export type Unrevisioned<T> = Omit<T, 'revision'>;

/**
 * A collection of revisioned documents, one row each (DegenView's document tables: an id, a
 * position, a JSON payload). Documents are stored as given, fields this version does not know
 * included, and handed out as copies: changing one changes nothing stored.
 *
 * A row this version cannot read is left out of reads (DegenView's lossy `documents`) and kept: a
 * write that would replace it is refused (`storage_unavailable`, `unreadable`).
 */
export interface DocumentStore<T extends Stored> {
  /** Every readable document, in insertion order unless the repository says another. */
  list(): T[];
  get(id: EntityId): T | undefined;
  /** Stores a new document under a new id at revision 0. */
  insert(draft: Draft<T>): StoreResult<T>;
  /**
   * Replaces the document of `document.id`, if it is still at `basedOn`; it is stored at the next
   * revision. Otherwise nothing changes and the refusal says the revision held now.
   */
  update(
    document: Unrevisioned<T>,
    basedOn: Revision,
  ): StoreResult<T, 'not_found' | 'revision_conflict'>;
  /** Deletes the document, if it is still at `basedOn`. */
  remove(id: EntityId, basedOn: Revision): StoreResult<void, 'not_found' | 'revision_conflict'>;
}

/**
 * Which page of a list: after `cursor` (the `nextCursor` a page handed out), at most `limit`.
 * DegenView loads a whole history into memory (`alert_event`, `webhook_delivery`); the server pages
 * the long ones, as the protocol's `PageQuery` asks.
 */
export interface PageRequest {
  readonly cursor?: Cursor;
  readonly limit: number;
}

/**
 * One page of a list, newest first, as DegenView orders its histories (`ORDER BY timestamp DESC,
 * rowid DESC`); `nextCursor` is absent on the last. A cursor stays good while newer items arrive:
 * the page after it never repeats or skips an older item. A cursor the list did not hand out reads
 * as the end.
 */
export interface Page<T> {
  readonly items: T[];
  readonly nextCursor?: Cursor;
}

declare const sealed: unique symbol;

/**
 * A secret as stored: encrypted by the secrets vault (S-03, AES-256-GCM), which alone seals and
 * opens it. DegenView keeps API keys and webhook secrets in the system keychain
 * (`service::keychain::api_keys`, `webhook_secrets`), apart from the data; here a repository keeps
 * the sealed value beside what it belongs to, never the plain one, and a response reports only
 * whether one is set (`SecretState`).
 */
export type SealedSecret = string & { readonly [sealed]: true };
