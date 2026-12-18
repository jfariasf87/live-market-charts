// Library import resolver for PineTS over the host's `LibrarySource` (`docs/pine-ts.md` §4.j
// "Libraries" and §4.b.1 version gate). Memoizes per resolver (one per compile / per instance) and
// hides any library source that does not declare Pine Script version 5 or 6.
import type { LibrarySource } from '@md/protocol/pine';
import type { IImportResolver, ImportInfo } from 'pinets';

/** PineTS's own version-directive pattern (§4.a / §4.b.1). */
export const PINE_VERSION_PATTERN = /^\s*\/\/\s*@version\s*=\s*(\d+)\s*$/im;

/** Options for `createImportResolver`. */
export interface ImportResolverOptions {
  /** Optional observer called when `LibrarySource.source(path)` throws. */
  readonly onError?: (error: unknown, path: string) => void;
}

/**
 * Resolver accepted by both `PineTS.setImportResolver` (as `IImportResolver | ImportResolverFn`)
 * and `Indicator.resolveImports` (as `IImportResolver`).
 */
export interface PineImportResolver extends IImportResolver {
  (path: string, info?: ImportInfo): Promise<string | null>;
  resolve(path: string, info?: ImportInfo): Promise<string | null>;
  configure(config: unknown): void;
}

/** Extracts the Pine version number declared by `//@version=N`, or `null` when absent. */
export function extractPineVersion(source: string): number | null {
  const match = PINE_VERSION_PATTERN.exec(source);
  if (match === null) return null;
  const version = Number(match[1]);
  return Number.isSafeInteger(version) ? version : null;
}

/** Whether `source` passes the mandatory §4.b.1 version gate (Pine Script version 5 or 6). */
export function passesVersionGate(source: string): boolean {
  const version = extractPineVersion(source);
  return version === 5 || version === 6;
}

/**
 * Creates a memoizing, version-gated import resolver over `source`. Construct one per compile and
 * one per instance so edited libraries are read anew on the next compile without time-based caching.
 */
export function createImportResolver(
  source: LibrarySource,
  options?: ImportResolverOptions,
): PineImportResolver {
  const cache = new Map<string, Promise<string | null>>();
  const onError = options?.onError;

  const resolvePath = (path: string): Promise<string | null> => {
    const cached = cache.get(path);
    if (cached !== undefined) {
      return cached;
    }

    const pending = (async (): Promise<string | null> => {
      let text: string | null;
      try {
        text = await source.source(path);
      } catch (error) {
        onError?.(error, path);
        return null;
      }
      if (text === null || !passesVersionGate(text)) {
        return null;
      }
      return text;
    })();

    cache.set(path, pending);
    return pending;
  };

  const resolver = ((path: string, _info?: ImportInfo): Promise<string | null> =>
    resolvePath(path)) as PineImportResolver;

  resolver.resolve = (path: string, _info: ImportInfo): Promise<string | null> => resolvePath(path);
  resolver.configure = (): void => {};

  return resolver;
}
