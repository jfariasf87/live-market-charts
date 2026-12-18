// The catalog the editor starts with, until the engine's arrives: empty, frozen and one object, so
// `@md/pine-lang`'s role decorations never reclassify the document on a cursor move. The engine's `catalog()` replaces it once.
import type { BuiltinCatalog } from '@md/protocol/pine';

const NONE: string[] = Object.freeze([]) as unknown as string[];

export const EMPTY_CATALOG: BuiltinCatalog = Object.freeze({
  functions: NONE,
  variables: NONE,
  constants: NONE,
  types: NONE,
  namespaces: Object.freeze([]) as unknown as BuiltinCatalog['namespaces'],
});
