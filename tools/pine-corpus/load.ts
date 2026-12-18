// Loads every Pine script the app ships (bundled indicators, demo scripts, protocol fixture
// scripts) plus any extra directory supplied via `MD_PINE_CORPUS` or CLI paths.
// Demo scripts are loaded via a runtime file URL so `@md/tools` keeps its layering boundary.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type ShippedGroup = 'bundled' | 'demo' | 'fixture';

export interface CorpusScript {
  readonly name: string;
  readonly group: string;
  readonly source: string;
  /** File path or logical origin for reporting. */
  readonly origin: string;
}

/** Repository root, two directories above `tools/pine-corpus/`. */
export const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

function collectPineFiles(path: string): string[] {
  const stats = statSync(path);
  if (!stats.isDirectory()) {
    return extname(path) === '.pine' ? [path] : [];
  }
  return readdirSync(path, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const child = join(path, entry.name);
      if (entry.isDirectory()) return collectPineFiles(child);
      return extname(entry.name) === '.pine' ? [child] : [];
    });
}

function readPineDir(dir: string, group: string): CorpusScript[] {
  return collectPineFiles(dir).map((file) => ({
    name: basename(file, '.pine'),
    group,
    source: readFileSync(file, 'utf8'),
    origin: file,
  }));
}

interface DemoModule {
  readonly DEMO_SCRIPTS: readonly { readonly name: string; readonly source: string }[];
}

async function readDemoScripts(): Promise<CorpusScript[]> {
  const file = join(REPO_ROOT, 'packages', 'indicators', 'src', 'demos', 'index.ts');
  const mod = (await import(pathToFileURL(file).href)) as DemoModule;
  return mod.DEMO_SCRIPTS.map((demo) => ({
    name: demo.name,
    group: 'demo',
    source: demo.source,
    origin: file,
  }));
}

/** Loads all shipped scripts: bundled indicators, demos, and protocol fixture scripts. */
export async function loadShippedScripts(): Promise<CorpusScript[]> {
  const bundledDir = join(REPO_ROOT, 'packages', 'indicators', 'pine');
  const fixtureDir = join(REPO_ROOT, 'packages', 'protocol', 'test', 'fixtures', 'pine', 'scripts');
  return [
    ...readPineDir(bundledDir, 'bundled'),
    ...(await readDemoScripts()),
    ...readPineDir(fixtureDir, 'fixture'),
  ];
}

/** Reads `.pine` scripts from extra paths (for example from `MD_PINE_CORPUS`). */
export function loadExternalScripts(paths: readonly string[]): CorpusScript[] {
  const out: CorpusScript[] = [];
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (trimmed === '') continue;
    const full = resolve(trimmed);
    if (!existsSync(full)) {
      throw new Error(`MD_PINE_CORPUS path does not exist: ${full}`);
    }
    const files = collectPineFiles(full);
    for (const file of files) {
      const parent = basename(dirname(file));
      out.push({
        name: basename(file, '.pine'),
        group: `corpus/${parent}`,
        source: readFileSync(file, 'utf8'),
        origin: file,
      });
    }
  }
  return out;
}

/** Splits `MD_PINE_CORPUS` (single path or OS-delimiter-separated paths) into individual paths. */
export function parseCorpusEnv(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '') return [];
  return value
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}
