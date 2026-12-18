// The migration over a table of DegenView scripts: `index.ts` gives it the real one, a test its own.
import { PINE_ENGINE, type PineInstanceConfig } from '@md/protocol/layout';
import type { StyleOverrides } from '@md/protocol/pine';
import { sha256Hex } from './sha256.ts';
import { degenviewOutputIds } from './sites.ts';
import type { DegenViewScript, OriginalSources } from './types.ts';

/** A style key: its output's kind, the output's id, and the attribute. */
const STYLE_KEY = /^([a-z_]+)\.(\d+)\.(.+)$/;

/** DegenView's output ids in `source` to ours, from where each output's call is. */
function renumbering(source: string): ReadonlyMap<number, number> {
  const ids = new Map<number, number>();
  for (const [ours, degenview] of degenviewOutputIds(source)) ids.set(degenview, ours);
  return ids;
}

/** The style keys under the new ids; a key that named no output is dropped, as it did nothing. */
function renumber(overrides: StyleOverrides, ids: ReadonlyMap<number, number>): StyleOverrides {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(overrides)) {
    const match = STYLE_KEY.exec(key);
    const id = match === null ? undefined : ids.get(Number(match[2]));
    if (match !== null && id !== undefined) next[`${match[1]}.${id}.${match[3]}`] = value;
  }
  return next;
}

export interface Migration {
  /** `source` itself, or the original that took its place when it is an unmodified DegenView one. */
  migrateScriptSource(source: string): string;
  /**
   * The instance as PineTS runs it: a saved DegenView script replaced by its original, and the
   * style keys under PineTS's ids. One already marked `engine: 'pinets'` is returned as it is.
   */
  migratePineInstance<T extends PineInstanceConfig>(instance: T): T;
}

/** The migration of DegenView's scripts in `table` (by their source's SHA-256) to `originals`. */
export function createMigration(
  table: ReadonlyMap<string, DegenViewScript>,
  originals: OriginalSources,
): Migration {
  function originalOf(
    source: string,
  ): { readonly source: string; readonly ids: ReadonlyMap<number, number> } | null {
    const script = table.get(sha256Hex(source.replace(/\r\n?/g, '\n')));
    if (script === undefined) return null;
    const { original } = script;
    const replacement =
      original.kind === 'bundled'
        ? originals.bundled[original.id]
        : originals.demos.find((demo) => demo.name === original.name)?.source;
    if (replacement === undefined) return null;
    return { source: replacement, ids: new Map(script.ids) };
  }

  return {
    migrateScriptSource: (source) => originalOf(source)?.source ?? source,
    migratePineInstance(instance) {
      if (instance.engine === PINE_ENGINE) return instance;
      const original = originalOf(instance.source);
      const ids = original?.ids ?? renumbering(instance.source);
      return {
        ...instance,
        source: original?.source ?? instance.source,
        styleOverrides: renumber(instance.styleOverrides, ids),
        engine: PINE_ENGINE,
      };
    },
  };
}
