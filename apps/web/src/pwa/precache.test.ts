// What the service worker keeps: every chunk of the page, and no language's catalog. The last test
// reads a build, when there is one made since the worker last changed.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LANGUAGE, LANGUAGES } from '../i18n/core.ts';
import { isCatalogChunk } from './precache.ts';

const dist = resolve(import.meta.dirname, '../../dist');

/** Whether `dist` holds a build made since the worker's sources last changed. */
function freshBuild(): boolean {
  const worker = join(dist, 'sw.js');
  if (!existsSync(worker) || !existsSync(join(dist, 'index.html'))) return false;
  const changed = Math.max(
    ...['precache.ts', 'sw.ts'].map((file) => statSync(join(import.meta.dirname, file)).mtimeMs),
  );
  return statSync(worker).mtimeMs >= changed;
}

describe('what the service worker keeps', () => {
  it('leaves out each language’s catalog, and only those', () => {
    for (const { code } of LANGUAGES) {
      expect([code, isCatalogChunk(`assets/${code}-DivNzrBB.js`)]).toEqual([
        code,
        code !== DEFAULT_LANGUAGE,
      ]);
    }
  });

  it('keeps every other chunk, a two-letter name included', () => {
    for (const url of [
      'assets/cx-CX14UjNu.js',
      'assets/ui-B0AqM9L0.js',
      'assets/index-CRVvpwye.js',
      'assets/esx-DivNzrBB.js',
      'assets/es-DivNzrBB.css',
      'es-DivNzrBB.js',
      'index.html',
    ]) {
      expect([url, isCatalogChunk(url)]).toEqual([url, false]);
    }
  });

  // A script the page starts with and the worker does not hold is asked of the server, which no
  // longer has it once a newer build is there: the page stays blank. The worker's list is the
  // build's, less what `isCatalogChunk` takes for a catalog.
  it.skipIf(!freshBuild())('holds every script the built page starts with', () => {
    const page = readFileSync(join(dist, 'index.html'), 'utf8');
    const worker = readFileSync(join(dist, 'sw.js'), 'utf8');
    const scripts = Array.from(
      page.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g),
      (match) => match[1] ?? '',
    );
    expect(scripts.length).toBeGreaterThan(0);
    expect(scripts.filter((script) => !worker.includes(`"${script}"`))).toEqual([]);
    expect(scripts.filter(isCatalogChunk)).toEqual([]);
  });
});
