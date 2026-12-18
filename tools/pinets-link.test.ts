// The About page offers the source of the PineTS the app runs, so its links move with the catalog.
// `pinets` in `pnpm-workspace.yaml`'s catalog is a build of our fork: its tarball, local
// (`file:…/v0.14.0-md.1/pinets-0.14.0.tgz`) or the asset of the fork's GitHub release of that tag
// (`…/releases/download/v0.14.0-md.1/pinets-0.14.0.tgz`), names PineTS's version and our tag
// (docs/pinets-upstream.md). The page links the fork at that tag, PineTS at that version, and
// says the version.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(resolve(repoRoot, path), 'utf8');

/** The tag and version a catalog entry names, or `null` when it is not a build of the fork. */
function forkBuild(entry: string): { readonly tag: string; readonly version: string } | null {
  const match = /\/(v(\d+\.\d+\.\d+)-md\.\d+)\/pinets-(\d+\.\d+\.\d+)\.tgz$/.exec(entry);
  if (match === null || match[2] !== match[3]) return null;
  return { tag: match[1] as string, version: match[3] as string };
}

const constant = (source: string, name: string) =>
  new RegExp(`const ${name} = '([^']+)'`).exec(source)?.[1];

describe('the PineTS links', () => {
  it('reads the tag and the version from a local tarball and from a release asset', () => {
    expect(forkBuild('file:../PineTS/releases/v0.14.0-md.1/pinets-0.14.0.tgz')).toEqual({
      tag: 'v0.14.0-md.1',
      version: '0.14.0',
    });
    expect(
      forkBuild(
        'https://github.com/jfariasf87/PineTS/releases/download/v0.14.0-md.2/pinets-0.14.0.tgz',
      ),
    ).toEqual({ tag: 'v0.14.0-md.2', version: '0.14.0' });
    // PineTS's own release, or a tag of another version than the tarball's, is no build of ours.
    expect(forkBuild('0.13.1')).toBeNull();
    expect(forkBuild('file:/x/v0.14.0-md.1/pinets-0.13.1.tgz')).toBeNull();
    expect(forkBuild('file:/x/pinets-0.14.0.tgz')).toBeNull();
  });

  it('name the fork’s tag and the version the catalog points at', () => {
    const entry = /^ {2}pinets: (\S+)$/m.exec(read('pnpm-workspace.yaml'))?.[1] ?? '';
    const build = forkBuild(entry);
    expect(build, `pinets in the catalog (${entry}) is a build of the fork`).not.toBeNull();
    if (build === null) return;
    const page = read('apps/web/src/features/about/AboutPage.tsx');
    expect(constant(page, 'PINETS_SOURCE_URL')).toBe(
      `https://github.com/jfariasf87/PineTS/tree/${build.tag}`,
    );
    expect(constant(page, 'PINETS_URL')).toBe(
      `https://github.com/LuxAlgo/PineTS/tree/v${build.version}`,
    );
    expect(constant(page, 'PINETS_VERSION')).toBe(build.version);
  });
});
