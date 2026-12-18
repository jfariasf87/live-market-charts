// Tests for the deterministic ustar source archive writer (`tools/source-archive.ts`):
// nested paths, exact 512-byte files, empty files, paths over 100 characters (ustar `prefix`),
// unchanged binary bytes, determinism across runs, sorting, skipped missing files, the execute
// bit of scripts, a download with no git history, and what it says when git is missing.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { PRIVATE_FILES } from './private-files.ts';
import {
  ARCHIVE_ROOT,
  createSourceArchive,
  createTar,
  FIXED_MTIME,
  listGitFiles,
  SourceArchiveError,
  writeSourceArchive,
} from './source-archive.ts';

/** Git's warnings (line ends, say) stay out of the test output. */
const QUIET = { stdio: 'pipe' } as const;

interface TarEntry {
  readonly fullName: string;
  readonly name: string;
  readonly prefix: string;
  readonly mode: number;
  readonly mtime: number;
  readonly content: Buffer;
}

function readCString(block: Buffer, start: number, length: number): string {
  const slice = block.subarray(start, start + length);
  const zero = slice.indexOf(0);
  return (zero === -1 ? slice : slice.subarray(0, zero)).toString('utf8');
}

/** Minimal POSIX ustar reader that verifies checksums, padding and trailer blocks. */
function readTar(tar: Buffer): TarEntry[] {
  expect(tar.length % 512).toBe(0);
  const entries: TarEntry[] = [];
  let offset = 0;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    const isZero = header.every((byte) => byte === 0);
    if (isZero) {
      // Standard tar ends with two 512-byte zero blocks.
      expect(offset + 1024).toBe(tar.length);
      expect(tar.subarray(offset + 512, offset + 1024).every((byte) => byte === 0)).toBe(true);
      break;
    }

    expect(header.subarray(257, 263).toString('ascii')).toBe('ustar\0');
    expect(header.subarray(263, 265).toString('ascii')).toBe('00');
    expect(header.subarray(156, 157).toString('ascii')).toBe('0');

    const storedChecksum = Number.parseInt(readCString(header, 148, 8).trim(), 8);
    let computedChecksum = 0;
    for (let i = 0; i < 512; i += 1) {
      computedChecksum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
    }
    expect(storedChecksum).toBe(computedChecksum);

    const name = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 155);
    const fullName = prefix.length > 0 ? `${prefix}/${name}` : name;
    const mode = Number.parseInt(readCString(header, 100, 8).trim(), 8);
    const size = Number.parseInt(readCString(header, 124, 12).trim(), 8);
    const mtime = Number.parseInt(readCString(header, 136, 12).trim(), 8);

    offset += 512;
    const content = Buffer.from(tar.subarray(offset, offset + size));
    offset += size;

    const remainder = size % 512;
    if (remainder !== 0) {
      const padding = tar.subarray(offset, offset + (512 - remainder));
      expect(padding.every((byte) => byte === 0)).toBe(true);
      offset += 512 - remainder;
    }

    entries.push({ fullName, name, prefix, mode, mtime, content });
  }

  return entries;
}

describe('source-archive tar writer', () => {
  const longPath =
    'packages/very-long-workspace-folder-name/src/sub-module/another-nested-directory/deeply-nested-file-over-hundred-chars.ts';
  const exact512 = Buffer.alloc(512, 0x41);
  const binaryWithCrlf = Buffer.from([0x00, 0x0d, 0x0a, 0xff, 0x7f, 0x42, 0x0d, 0x0a]);

  const files = new Map<string, Uint8Array>([
    ['README.md', Buffer.from('# Live Market Charts\r\n', 'utf8')],
    ['apps/web/src/empty.txt', Buffer.alloc(0)],
    ['apps/web/src/exact-512.bin', exact512],
    ['apps/web/src/nested/binary.dat', binaryWithCrlf],
    [longPath, Buffer.from('export const ok = true;\n', 'utf8')],
  ]);

  it('round-trips nested folders, exact 512-byte files, empty files, and >100-char paths via ustar prefix', () => {
    expect(`${ARCHIVE_ROOT}/${longPath}`.length).toBeGreaterThan(100);

    const tgz = createSourceArchive([...files.keys()], (path) => files.get(path));
    const entries = readTar(gunzipSync(tgz));

    expect(entries).toHaveLength(files.size);
    const byName = new Map(entries.map((entry) => [entry.fullName, entry]));

    for (const [relPath, expectedBytes] of files) {
      const entry = byName.get(`${ARCHIVE_ROOT}/${relPath}`);
      expect(entry, `missing entry ${relPath}`).toBeDefined();
      expect(entry?.mtime).toBe(FIXED_MTIME);
      expect(entry?.mode).toBe(0o644);
      expect(entry?.content.equals(Buffer.from(expectedBytes))).toBe(true);
    }

    const longEntry = byName.get(`${ARCHIVE_ROOT}/${longPath}`);
    expect(longEntry?.prefix.length).toBeGreaterThan(0);
    expect(longEntry?.name.length).toBeLessThanOrEqual(100);
    expect(longEntry?.prefix.length).toBeLessThanOrEqual(155);
  });

  it('sorts entries in code-point order and produces identical bytes across runs', () => {
    const orderA = [longPath, 'README.md', 'apps/web/src/empty.txt', 'apps/web/src/exact-512.bin'];
    const orderB = ['apps/web/src/exact-512.bin', 'apps/web/src/empty.txt', 'README.md', longPath];

    const first = createSourceArchive(orderA, (path) => files.get(path));
    const second = createSourceArchive(orderB, (path) => files.get(path));

    expect(Buffer.compare(first, second)).toBe(0);

    const names = readTar(gunzipSync(first)).map((entry) => entry.fullName);
    expect(names).toEqual([
      `${ARCHIVE_ROOT}/README.md`,
      `${ARCHIVE_ROOT}/apps/web/src/empty.txt`,
      `${ARCHIVE_ROOT}/apps/web/src/exact-512.bin`,
      `${ARCHIVE_ROOT}/${longPath}`,
    ]);
  });

  it('normalizes Windows paths to POSIX names and skips missing files', () => {
    const paths = [win32.join('dir', 'sub', 'kept.txt'), win32.join('dir', 'missing.txt')];
    const tar = createTar(paths, (path) =>
      path.endsWith('kept.txt') ? Buffer.from('kept', 'utf8') : null,
    );
    const entries = readTar(tar);
    expect(entries.map((entry) => entry.fullName)).toEqual([`${ARCHIVE_ROOT}/dir/sub/kept.txt`]);
    expect(entries[0]?.content.toString('utf8')).toBe('kept');
  });

  it('writes the files it is told run as programs with mode 0755, the rest 0644', () => {
    const tar = createTar(['start.sh', 'README.md'], (path) => Buffer.from(path, 'utf8'), {
      isExecutable: (path) => path === 'start.sh',
    });
    const modes = Object.fromEntries(readTar(tar).map((entry) => [entry.fullName, entry.mode]));
    expect(modes).toEqual({
      [`${ARCHIVE_ROOT}/README.md`]: 0o644,
      [`${ARCHIVE_ROOT}/start.sh`]: 0o755,
    });
  });

  it("keeps git's record of the execute bit, and an untracked script's own", () => {
    const repo = mkdtempSync(join(tmpdir(), 'md-archive-repo-'));
    const out = mkdtempSync(join(tmpdir(), 'md-archive-out-'));
    try {
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], QUIET);
      git('init', '--quiet');
      writeFileSync(join(repo, 'README.md'), '# Live Market Charts\n');
      writeFileSync(join(repo, 'start.sh'), '#!/bin/sh\n');
      writeFileSync(join(repo, 'tool.sh'), '#!/bin/sh\n', { mode: 0o755 });
      git('add', 'README.md');
      // Git's record stands whatever the file system keeps: none on Windows, or another one.
      git('add', '--chmod=+x', 'start.sh');
      git('add', '--chmod=-x', 'tool.sh');
      writeFileSync(join(repo, 'new.sh'), '#!/bin/sh\n', { mode: 0o755 });
      // As every file of a build context sent from Windows is: executable, but no script.
      writeFileSync(join(repo, 'notes.txt'), '# notes\n', { mode: 0o755 });

      const archive = writeSourceArchive(repo, join(out, 'source.tgz'));
      const entries = readTar(gunzipSync(archive));
      const modes = Object.fromEntries(entries.map((entry) => [entry.fullName, entry.mode]));
      expect(modes).toEqual({
        [`${ARCHIVE_ROOT}/README.md`]: 0o644,
        // Windows file systems keep no execute bit, so an untracked script there has none.
        [`${ARCHIVE_ROOT}/new.sh`]: process.platform === 'win32' ? 0o644 : 0o755,
        [`${ARCHIVE_ROOT}/notes.txt`]: 0o644,
        [`${ARCHIVE_ROOT}/start.sh`]: 0o755,
        [`${ARCHIVE_ROOT}/tool.sh`]: 0o644,
      });
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('leaves out what the checkout keeps to itself', () => {
    const repo = mkdtempSync(join(tmpdir(), 'md-archive-repo-'));
    const out = mkdtempSync(join(tmpdir(), 'md-archive-out-'));
    try {
      execFileSync('git', ['-C', repo, 'init', '--quiet'], QUIET);
      mkdirSync(join(repo, 'notes'));
      mkdirSync(join(repo, 'tools'));
      writeFileSync(join(repo, 'README.md'), '# Live Market Charts\n');
      writeFileSync(join(repo, 'a.yaml'), 'a: 1\n# private:start\nb: 2\n# private:end\n');
      writeFileSync(join(repo, 'notes', 'plan.txt'), 'mine');
      writeFileSync(
        join(repo, PRIVATE_FILES),
        JSON.stringify([
          { path: 'notes/', reason: 'plans' },
          { path: PRIVATE_FILES, reason: 'this list' },
        ]),
      );
      const archive = writeSourceArchive(repo, join(out, 'source.tgz'));
      const entries = readTar(gunzipSync(archive));
      expect(entries.map((entry) => [entry.fullName, entry.content.toString('utf8')])).toEqual([
        [`${ARCHIVE_ROOT}/README.md`, '# Live Market Charts\n'],
        [`${ARCHIVE_ROOT}/a.yaml`, 'a: 1\n'],
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('refuses paths whose filename component cannot fit in a ustar header', () => {
    const unsplit = `a/${'x'.repeat(101)}.txt`;
    expect(() => createTar([unsplit], () => Buffer.from('hi', 'utf8'))).toThrow(SourceArchiveError);
    try {
      createTar([unsplit], () => Buffer.from('hi', 'utf8'));
    } catch (error) {
      expect(error).toBeInstanceOf(SourceArchiveError);
      expect((error as SourceArchiveError).kind).toBe('invalid_path');
    }
  });

  it('lists a download that is no git checkout by its own .gitignore, wherever it lies', () => {
    const outer = mkdtempSync(join(tmpdir(), 'md-archive-outer-'));
    const dir = join(outer, 'download');
    try {
      mkdirSync(join(dir, 'dist'), { recursive: true });
      writeFileSync(join(dir, '.gitignore'), 'dist/\n.env\n');
      writeFileSync(join(dir, '.env'), 'SECRET=1\n');
      writeFileSync(join(dir, 'dist', 'out.js'), 'built');
      writeFileSync(join(dir, 'a.ts'), 'export {};\n');
      expect(listGitFiles(dir).sort()).toEqual(['.gitignore', 'a.ts']);
      const names = () =>
        readTar(gunzipSync(writeSourceArchive(dir, join(dir, 'dist', 'source.tgz')))).map(
          (entry) => entry.fullName,
        );
      expect(names()).toEqual([`${ARCHIVE_ROOT}/.gitignore`, `${ARCHIVE_ROOT}/a.ts`]);
      // Unpacked inside somebody's repository, which ignores it.
      execFileSync('git', ['-C', outer, 'init', '--quiet'], QUIET);
      writeFileSync(join(outer, '.gitignore'), 'download/\n');
      expect(names()).toEqual([`${ARCHIVE_ROOT}/.gitignore`, `${ARCHIVE_ROOT}/a.ts`]);
      expect(readdirSync(dir).sort()).toEqual(['.env', '.gitignore', 'a.ts', 'dist']);
    } finally {
      rmSync(outer, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('says what to do when git is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-archive-no-git-'));
    vi.stubEnv('PATH', dir);
    let caught: unknown;
    try {
      listGitFiles(dir);
    } catch (error) {
      caught = error;
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
    expect(caught).toBeInstanceOf(SourceArchiveError);
    expect((caught as SourceArchiveError).kind).toBe('git_unavailable');
    expect((caught as SourceArchiveError).message).toContain('https://git-scm.com');
  });
});
