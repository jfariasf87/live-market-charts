import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

interface SourceMap {
  readonly sources: readonly string[];
}

const builds = [
  { path: resolve(import.meta.dirname, '../../dist'), name: 'personal', spanishParts: 1 },
];
const folders = [resolve(import.meta.dirname)];

/** The catalogs' last change: a build older than this says nothing about them. */
const catalogsChanged = Math.max(
  ...folders.flatMap((folder) =>
    readdirSync(folder)
      // The catalogs themselves (en.ts, es.ts, …), not this test or the code beside them.
      .filter((file) => /^[a-z]{2}\.ts$/.test(file))
      .map((file) => statSync(join(folder, file)).mtimeMs),
  ),
);

/** Whether `path` holds a build made since the catalogs last changed. */
function freshBuild(path: string): boolean {
  const page = join(path, 'index.html');
  return existsSync(page) && statSync(page).mtimeMs >= catalogsChanged;
}

for (const { path, name, spanishParts } of builds) {
  // Build acceptance runs this again after building both apps. A clean checkout has no dist, and a
  // working one may hold an older build: neither says anything of the catalogs as they are.
  it.skipIf(!freshBuild(path))(`${name} loads Spanish on demand`, () => {
    const html = readFileSync(join(path, 'index.html'), 'utf8');
    const initial = Array.from(
      html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g),
      (match) => match[1],
    );
    expect(initial.length).toBeGreaterThan(0);
    const chunks = readdirSync(join(path, 'assets'))
      .filter((file) => file.endsWith('.js.map'))
      .map((file) => ({
        file: file.slice(0, -4),
        sources: (JSON.parse(readFileSync(join(path, 'assets', file), 'utf8')) as SourceMap)
          .sources,
      }));
    const english = chunks.filter(({ sources }) =>
      sources.some((source) => source.endsWith('/i18n/en.ts')),
    );
    const spanish = chunks.filter(({ sources }) =>
      sources.some((source) => source.endsWith('/i18n/es.ts')),
    );
    expect(english.every(({ file }) => initial.includes(file))).toBe(true);
    expect(english.length).toBeGreaterThan(0);
    expect(spanish).toHaveLength(spanishParts);
    expect(spanish.filter(({ file }) => initial.includes(file))).toEqual([]);
  });
}
