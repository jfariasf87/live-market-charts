// Ported from DegenView src/store/scripts/registry.rs (GPL-3.0-only).
// Real `LibrarySource` for the Pine bridge: resolves `import user/Name/version` by matching the
// middle path segment against saved library scripts' `name`, falling back to the title declared
// inside `library("…")` (ignoring user and version, matching DegenView's `LibraryRegistry`).
import type { LibraryPath, LibrarySource, Script } from '@md/protocol/pine';

/** The fields of `@md/protocol/pine`'s `Script` needed to index saved library scripts. */
export type LibraryScriptEntry = Pick<Script, 'name' | 'kind' | 'source'>;

/**
 * Injected script lookup for `createLibrarySource`: backed by `ScriptRepository` on the server
 * or the script store / API cache in the browser.
 */
export interface ScriptLookup {
  /** Lists saved scripts (at least every `kind: 'library'` script). */
  list(): Promise<readonly LibraryScriptEntry[]> | readonly LibraryScriptEntry[];
}

/** Configuration for `createLibrarySource`. */
export interface LibrarySourceOptions {
  /** Optional observer called when `ScriptLookup.list()` throws. */
  readonly onError?: (error: unknown, path: LibraryPath) => void;
}

function trimStartSpaceTab(text: string): string {
  let index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code !== 0x20 && code !== 0x09) break;
    index += 1;
  }
  return text.slice(index);
}

/**
 * Extracts the library name from an import path `user/Name/version`: its middle segment when the
 * path has exactly three non-empty `/`-separated parts.
 */
export function libraryNameOfPath(path: string): string | null {
  const parts = path.split('/').filter((part) => part.length > 0);
  if (parts.length !== 3) return null;
  return parts[1] ?? null;
}

/**
 * The title a `library("Title")` or `library('Title')` declaration gives, which an import path can
 * match when no saved library has that file/script name (`registry::title_of`).
 */
export function titleOf(source: string): string | null {
  for (const line of source.split(/\r?\n/)) {
    const trimmed = trimStartSpaceTab(line);
    if (!trimmed.startsWith('library')) continue;
    const afterKeyword = trimStartSpaceTab(trimmed.slice('library'.length));
    if (!afterKeyword.startsWith('(')) continue;
    const afterParen = trimStartSpaceTab(afterKeyword.slice(1));
    const quote = afterParen[0];
    if (quote !== '"' && quote !== "'") return null;
    const inner = afterParen.slice(1);
    const end = inner.indexOf(quote);
    if (end === -1) return null;
    if (end > 0) {
      return inner.slice(0, end);
    }
  }
  return null;
}

/**
 * Resolves `path` (`user/Name/version`) against `scripts` using DegenView's `LibraryRegistry`
 * rules: only `kind === 'library'` scripts participate; an exact `script.name` match wins over a
 * `library("Title")` match; for duplicate names the later entry wins, and for duplicate titles
 * the first entry wins.
 */
export function resolveLibrarySource(
  scripts: readonly LibraryScriptEntry[],
  path: string,
): string | null {
  const name = libraryNameOfPath(path);
  if (name === null) return null;

  const byName = new Map<string, string>();
  const byTitle = new Map<string, string>();
  for (const script of scripts) {
    if (script.kind !== 'library') continue;
    byName.set(script.name, script.source);
    const title = titleOf(script.source);
    if (title !== null && !byTitle.has(title)) {
      byTitle.set(title, script.source);
    }
  }

  return byName.get(name) ?? byTitle.get(name) ?? null;
}

/**
 * Creates a `LibrarySource` backed by an injected `ScriptLookup`, following DegenView's
 * `store::scripts::registry::LibraryRegistry` name and `library("…")` title matching rules.
 */
export function createLibrarySource(
  lookup: ScriptLookup,
  options: LibrarySourceOptions = {},
): LibrarySource {
  const onError = options.onError;
  return {
    async source(path: LibraryPath): Promise<string | null> {
      if (libraryNameOfPath(path) === null) return null;
      let scripts: readonly LibraryScriptEntry[];
      try {
        scripts = await lookup.list();
      } catch (error) {
        onError?.(error, path);
        return null;
      }
      return resolveLibrarySource(scripts, path);
    },
  };
}
