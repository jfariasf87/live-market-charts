// Shapes every domain's routes share: path ids, query-string numbers, revision checks, cursor
// pages and write-only secrets. A leaf module: the domain folders import it directly, and
// `rest/index.ts` re-exports it beside the route aggregate.
import { type ZodType, z } from 'zod';
import { EntityId, Revision } from '../base/index.ts';

/**
 * A whole number read from a query string. The server receives text (`?limit=50`); a typed
 * client may pass the number itself, which its query encoder turns into text.
 */
export function queryInt(min: number, max: number) {
  return z
    .union([
      z.number(),
      z
        .string()
        .regex(/^-?\d{1,16}$/, 'not a whole number')
        .transform(Number),
    ])
    .pipe(z.number().int().min(min).max(max));
}

/** Epoch milliseconds, UTC, read from a query string. */
export const QueryEpochMs = queryInt(0, Number.MAX_SAFE_INTEGER);

/** Path parameters of a route on one stored entity: `/watchlists/:id`. */
export const IdParams = z.object({ id: EntityId });
export type IdParams = z.infer<typeof IdParams>;

/**
 * The query of a `DELETE` on a revisioned document: the revision the client read. A mismatch is
 * a `409` with code `revision_conflict`.
 */
export const RevisionQuery = z.object({ revision: queryInt(0, Number.MAX_SAFE_INTEGER) });
export type RevisionQuery = z.infer<typeof RevisionQuery>;

/** The revision a write is based on, carried in the body of every revision-checked write. */
export const RevisionField = { revision: Revision };

/** Opaque position in a paged list, handed back by the server as `nextCursor`. */
export const Cursor = z.string().min(1).max(256);
export type Cursor = z.infer<typeof Cursor>;

/** The most items one page of a paged list holds. */
export const MAX_PAGE_SIZE = 500;
/** Items in a page when the query names no `limit`. */
export const DEFAULT_PAGE_SIZE = 100;

/**
 * Query of a paged list, newest first. `cursor` is the `nextCursor` of the page before; absent
 * asks for the newest page. `limit` defaults to `DEFAULT_PAGE_SIZE`.
 */
export const PageQuery = z.object({
  cursor: Cursor.optional(),
  limit: queryInt(1, MAX_PAGE_SIZE).optional(),
});
export type PageQuery = z.infer<typeof PageQuery>;

/** One page of a list, newest first. `nextCursor` is absent on the last page. */
export function pageOf<T extends ZodType>(item: T) {
  return z.object({ items: z.array(item).max(MAX_PAGE_SIZE), nextCursor: Cursor.optional() });
}

/**
 * How a response reports a write-only secret (a webhook's `{{secret}}`, a provider API key): only
 * whether one is stored. The value never leaves the server.
 */
export const SecretState = z.object({ isSet: z.boolean() });
export type SecretState = z.infer<typeof SecretState>;

/** The longest secret the server stores, as DegenView's `webhook::policy::MAXIMUM_SECRET_LENGTH`. */
export const MAX_SECRET_CHARS = 2048;

// Control characters (C0, DEL, C1): a secret holding one could break a header or a log line.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the characters are what it refuses.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * A secret value as a client sends it: non-empty, at most `MAX_SECRET_CHARS`, no control
 * characters (DegenView's `webhook::policy::validate_secret`). It is stored as typed, not trimmed.
 */
export const SecretValue = z
  .string()
  .min(1, 'Enter the secret.')
  .max(MAX_SECRET_CHARS, `Secrets are limited to ${MAX_SECRET_CHARS} characters.`)
  .refine(
    (value) => !CONTROL_CHARACTER.test(value),
    "The secret can't contain line breaks or control characters.",
  );

/**
 * A write to a secret field: a string sets it, `null` removes it, and leaving the field out keeps
 * what is stored.
 */
export const SecretWrite = SecretValue.nullable();
export type SecretWrite = z.infer<typeof SecretWrite>;

/** Whether `text` holds a control character; shared by the name rules of several domains. */
export function hasControlCharacter(text: string): boolean {
  return CONTROL_CHARACTER.test(text);
}

/** A file the server hands back for the client to save: a suggested name and its text. */
export const TextFile = z.object({
  fileName: z.string().min(1).max(255),
  text: z.string(),
});
export type TextFile = z.infer<typeof TextFile>;

/** Whether `values` holds no value twice. */
export function isDistinct(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}
