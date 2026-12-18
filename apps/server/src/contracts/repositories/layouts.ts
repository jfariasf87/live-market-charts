import type { Layout } from '@md/protocol/layout';
import type { DocumentStore } from '../store.ts';

/**
 * Saved layouts, one document each (DegenView's `saved_view` document table). A layout is stored
 * exactly as written, fields this version does not know included, so an older client writing a
 * newer one's layout back loses nothing. Only `PUT /layouts/:id` is checked against the revision
 * the client read; a rename, a duplicate or a delete is based on the revision the service reads.
 */
export type LayoutRepository = DocumentStore<Layout>;
