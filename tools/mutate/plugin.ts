// The mutant plugin of the mutation runner (`run.ts`): one mutation of one source file, applied as
// Vite loads the file, so every transform sees the mutated source exactly as if it were on disk.
// The file itself never changes, so the mutants of one checkout can run side by side, and a crash
// or a timeout leaves nothing to restore.
//
// Vitest's module cache on disk (`fsModuleCache`, on by default, in `node_modules/.vitest-cache`)
// must be off in a run that uses this plugin; `worker.ts` turns it off. The cache's key is the
// file's content on disk and the plugins' names, and no mutant changes either: with the cache on,
// the first mutant of a file is stored as that file's transform, and every later run is served it,
// whatever its own mutant is.
import { readFileSync } from 'node:fs';

/** One mutation: in `file` (absolute), the text `from`, which occurs exactly once, becomes `to`. */
export interface Mutant {
  readonly file: string;
  readonly from: string;
  readonly to: string;
}

/** What the plugin did in a run. A verdict is only as good as this record. */
export interface MutantTrace {
  /** Times the mutated source was handed to Vite. Zero: nothing loaded the file through Vite. */
  applied: number;
  /** Why the run says nothing of the mutant: its file was used without the mutation. */
  problem: string | null;
}

/** A module id or path as one key: no query, forward slashes, lower case (Windows ignores case). */
export function pathKey(path: string): string {
  const [bare = ''] = path.split('?');
  return bare.replaceAll('\\', '/').toLowerCase();
}

/** `code` with `mutant` applied. Throws unless its text occurs exactly once. */
export function applyMutant(code: string, mutant: Mutant): string {
  const parts = code.split(mutant.from);
  const [before, after] = parts;
  if (parts.length !== 2 || before === undefined || after === undefined) {
    throw new Error(`The mutant's text occurs ${parts.length - 1} times in ${mutant.file}.`);
  }
  return before + mutant.to + after;
}

/**
 * A Vite plugin that loads `mutant`'s file mutated, and the record of what it did. Without a mutant
 * (the control run) it loads nothing: the run is the same but for the mutation.
 */
export function mutantPlugin(mutant: Mutant | null) {
  const target = mutant === null ? null : pathKey(mutant.file);
  const trace: MutantTrace = { applied: 0, problem: null };
  /** The ids this plugin loaded: any other id of the file reached Vite without the mutation. */
  const loaded = new Set<string>();
  const plugin = {
    name: 'md-mutant',
    enforce: 'pre' as const,
    load(id: string) {
      if (mutant === null || pathKey(id) !== target) return null;
      if (id.includes('?')) {
        // `?raw`, `?url` and the like have loaders of their own, which read the file on disk.
        trace.problem ??= `The file is also loaded as ${id}, which is not mutated.`;
        return null;
      }
      try {
        const code = applyMutant(readFileSync(mutant.file, 'utf8'), mutant);
        loaded.add(id);
        trace.applied += 1;
        return { code, map: null };
      } catch (error) {
        trace.problem ??= error instanceof Error ? error.message : String(error);
        throw error;
      }
    },
    transform(_code: string, id: string) {
      // Loaded by a plugin before this one: the code being transformed is not the mutant.
      if (mutant !== null && pathKey(id) === target && !id.includes('?') && !loaded.has(id)) {
        trace.problem ??= `Another plugin loads ${id}, so the mutant is not applied.`;
      }
      return null;
    },
  };
  return { plugin, trace };
}
