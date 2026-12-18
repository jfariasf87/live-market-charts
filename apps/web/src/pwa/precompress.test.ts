// @vitest-environment node
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { precompress } from '../../scripts/precompress.ts';

it('compresses the page extensions at 1,024 bytes and preserves the same files on a second run', () => {
  const root = mkdtempSync(join(tmpdir(), 'md-precompress-'));
  const pages = [
    'assets/main.js',
    'assets/theme.css',
    'index.html',
    'assets/icon.svg',
    'data.json',
    'manifest.webmanifest',
  ];
  const skipped = ['assets/main.js.map', 'source.tgz', 'image.png', 'main.js.br', 'main.js.gz'];
  const source = Buffer.from('0123456789abcdef'.repeat(64));
  const sidecars = pages.flatMap((path) => [`${path}.br`, `${path}.gz`]);
  const contents = [...pages, ...skipped, 'small.js', ...sidecars];
  const names = () =>
    readdirSync(root, { encoding: 'utf8', recursive: true })
      .map((name) => name.replaceAll('\\', '/'))
      .sort();

  try {
    for (const name of [...pages, ...skipped, 'small.js']) {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, name === 'small.js' ? source.subarray(1) : source);
    }
    precompress(root);
    expect(names()).toEqual(['assets', ...contents].sort());
    for (const name of pages) {
      const path = join(root, name);
      expect(brotliDecompressSync(readFileSync(`${path}.br`))).toEqual(source);
      expect(gunzipSync(readFileSync(`${path}.gz`))).toEqual(source);
    }

    const timestamp = new Date(1_700_000_000_000);
    for (const name of sidecars) utimesSync(join(root, name), timestamp, timestamp);
    const firstRun = contents.map((name) => readFileSync(join(root, name)));
    precompress(root);
    expect(names()).toEqual(['assets', ...contents].sort());
    expect(contents.map((name) => readFileSync(join(root, name)))).toEqual(firstRun);
    expect(sidecars.map((name) => statSync(join(root, name)).mtimeMs)).toEqual(
      sidecars.map(() => timestamp.getTime()),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
