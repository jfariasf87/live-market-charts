// Builds a deterministic gzipped POSIX ustar source archive (.tgz) of the working tree's
// git-tracked and non-ignored files, under `live-market-charts/`, so the running app can serve the
// complete source of the exact build as the AGPL asks. Scripts keep their execute bit (mode 0755,
// from git's record, or a script's own when git does not track it); every other file is 0644.
//
// Usage:
//   node tools/source-archive.ts <repository root> <output file>

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { privateEntry, publicBytes, readPrivateFiles } from './private-files.ts';

/** Top-level folder every archived file sits under. */
export const ARCHIVE_ROOT = 'live-market-charts';

/** Fixed Unix timestamp (seconds) written into tar headers so identical trees give identical bytes. */
export const FIXED_MTIME = 0;

const BLOCK_SIZE = 512;
const NAME_MAX = 100;
const PREFIX_MAX = 155;
const MAX_FILE_SIZE = 0o77777777777;
const FILE_MODE_OCTAL = '0000644\0';
const EXECUTABLE_MODE_OCTAL = '0000755\0';
/** Git's mode for an executable file, as `git ls-files --stage` lists it. */
const GIT_EXECUTABLE = '100755';
const ZERO_OCTAL_8 = '0000000\0';

export type SourceArchiveErrorKind = 'git_unavailable' | 'invalid_path' | 'file_too_large';

export class SourceArchiveError extends Error {
  readonly kind: SourceArchiveErrorKind;

  constructor(kind: SourceArchiveErrorKind, message: string) {
    super(message);
    this.kind = kind;
    this.name = 'SourceArchiveError';
  }
}

/** Reads the raw bytes of `path`, or returns `null`/`undefined` when the file should be skipped. */
export type ReadEntry = (path: string) => Uint8Array | null | undefined;

export interface CreateTarOptions {
  /** Top-level directory prefix in the archive (default `live-market-charts`; pass `''` for none). */
  readonly root?: string;
  /** Fixed modification time in Unix seconds (default `0`). */
  readonly mtime?: number;
  /** Whether the file at `path` (as `paths` names it) runs as a program: mode 0755, else 0644. */
  readonly isExecutable?: (path: string, content: Uint8Array) => boolean;
}

/**
 * Normalizes a relative path to POSIX `/` separators (a Windows path's `\` included) with no
 * leading `./` or `/`.
 */
export function normalizeEntryPath(rawPath: string): string {
  const slashes = rawPath.replaceAll('\\', '/');
  const parts = slashes.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  if (parts.length === 0 || parts.some((segment) => segment === '..')) {
    throw new SourceArchiveError('invalid_path', `Invalid archive entry path: ${rawPath}`);
  }
  return parts.join('/');
}

/** Splits an archive path into ustar `prefix` (<= 155 UTF-8 bytes) and `name` (<= 100 UTF-8 bytes). */
export function splitUstarPath(fullPath: string): {
  readonly prefix: string;
  readonly name: string;
} {
  if (Buffer.byteLength(fullPath, 'utf8') <= NAME_MAX) {
    return { prefix: '', name: fullPath };
  }
  let split = fullPath.lastIndexOf('/');
  while (split > 0) {
    const prefix = fullPath.slice(0, split);
    const name = fullPath.slice(split + 1);
    if (
      name.length > 0 &&
      Buffer.byteLength(prefix, 'utf8') <= PREFIX_MAX &&
      Buffer.byteLength(name, 'utf8') <= NAME_MAX
    ) {
      return { prefix, name };
    }
    split = fullPath.lastIndexOf('/', split - 1);
  }
  throw new SourceArchiveError(
    'invalid_path',
    `Archive path cannot fit in a ustar header: ${fullPath}`,
  );
}

function encodeOctal12(value: number): string {
  return `${Math.trunc(value).toString(8).padStart(11, '0')}\0`;
}

function buildUstarHeader(
  fullPath: string,
  size: number,
  mtime: number,
  executable: boolean,
): Buffer {
  if (size < 0 || size > MAX_FILE_SIZE) {
    throw new SourceArchiveError(
      'file_too_large',
      `File exceeds ustar size limit (${size} bytes): ${fullPath}`,
    );
  }
  const { prefix, name } = splitUstarPath(fullPath);
  const header = Buffer.alloc(BLOCK_SIZE);

  Buffer.from(name, 'utf8').copy(header, 0);
  header.write(executable ? EXECUTABLE_MODE_OCTAL : FILE_MODE_OCTAL, 100, 'ascii');
  header.write(ZERO_OCTAL_8, 108, 'ascii');
  header.write(ZERO_OCTAL_8, 116, 'ascii');
  header.write(encodeOctal12(size), 124, 'ascii');
  header.write(encodeOctal12(mtime), 136, 'ascii');
  // The checksum is calculated with the 8-byte checksum field filled with ASCII spaces.
  header.fill(0x20, 148, 156);
  header.write('0', 156, 'ascii');
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  header.write(ZERO_OCTAL_8, 329, 'ascii');
  header.write(ZERO_OCTAL_8, 337, 'ascii');
  if (prefix.length > 0) {
    Buffer.from(prefix, 'utf8').copy(header, 345);
  }

  let checksum = 0;
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    checksum += header[i] ?? 0;
  }
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return header;
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Builds an uncompressed POSIX ustar tar archive from `paths` using `read`.
 * Entries are normalized to POSIX names, deduplicated, sorted in code-point order, placed under
 * `options.root` (default `live-market-charts/`), and written with unchanged bytes, a fixed mtime,
 * and mode 0755 for what `options.isExecutable` names (0644 for the rest).
 */
export function createTar(
  paths: readonly string[],
  read: ReadEntry,
  options: CreateTarOptions = {},
): Buffer {
  const root = options.root === undefined ? ARCHIVE_ROOT : options.root;
  const normalizedRoot = root.length === 0 ? '' : normalizeEntryPath(root);
  const mtime = options.mtime ?? FIXED_MTIME;

  const byArchivePath = new Map<string, string>();
  for (const rawPath of paths) {
    const normalized = normalizeEntryPath(rawPath);
    const archivePath = normalizedRoot.length > 0 ? `${normalizedRoot}/${normalized}` : normalized;
    if (!byArchivePath.has(archivePath)) {
      byArchivePath.set(archivePath, rawPath);
    }
  }

  const sorted = [...byArchivePath.entries()].sort(([a], [b]) => compareCodePoint(a, b));
  const chunks: Buffer[] = [];

  for (const [archivePath, sourcePath] of sorted) {
    const content = read(sourcePath);
    if (content === null || content === undefined) continue;
    const body = Buffer.from(content.buffer, content.byteOffset, content.byteLength);
    const executable = options.isExecutable?.(sourcePath, content) === true;
    chunks.push(buildUstarHeader(archivePath, body.byteLength, mtime, executable));
    if (body.byteLength > 0) {
      chunks.push(body);
      const remainder = body.byteLength % BLOCK_SIZE;
      if (remainder !== 0) {
        chunks.push(Buffer.alloc(BLOCK_SIZE - remainder));
      }
    }
  }

  // Standard tar end-of-archive marker: two 512-byte zero blocks.
  chunks.push(Buffer.alloc(BLOCK_SIZE * 2));
  return Buffer.concat(chunks);
}

/** Compresses a tar buffer into a deterministic gzip stream (`.tgz`). */
export function compressTar(tar: Uint8Array): Buffer {
  const gz = gzipSync(tar);
  // Zero MTIME (bytes 4..7) and fix OS (byte 9) to Unix (3) so output is identical across OSes.
  // gzipSync writes FLG=0 (no header CRC), so these bytes are outside any header checksum.
  if (gz.length >= 10 && gz[0] === 0x1f && gz[1] === 0x8b && gz[3] === 0) {
    gz[4] = 0;
    gz[5] = 0;
    gz[6] = 0;
    gz[7] = 0;
    gz[9] = 3;
  }
  return gz;
}

/** Builds a deterministic `.tgz` archive from `paths` using `read`. */
export function createSourceArchive(
  paths: readonly string[],
  read: ReadEntry,
  options: CreateTarOptions = {},
): Buffer {
  return compressTar(createTar(paths, read, options));
}

function git(args: readonly string[]): Buffer {
  try {
    return execFileSync('git', args, {
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const said = (error as { stderr?: Buffer | null }).stderr?.toString('utf8').trim() ?? '';
    throw new SourceArchiveError(
      'git_unavailable',
      'Cannot create source archive: git could not list the files here. ' +
        (said || 'Install it from https://git-scm.com and try again.'),
    );
  }
}

/**
 * The NUL-separated entries `git ls-files <args>` lists in `repoRoot`. A folder that is no checkout
 * (a release downloaded without git's history) is read through an empty repository made elsewhere
 * for the moment, so its own `.gitignore` decides, never a repository it happens to lie in.
 * Throws `SourceArchiveError('git_unavailable', ...)` when git is missing or fails.
 */
function gitListing(repoRoot: string, args: readonly string[]): string[] {
  const listing = ['-C', repoRoot, 'ls-files', '-z', ...args];
  let stdout: Buffer;
  if (existsSync(join(repoRoot, '.git'))) {
    stdout = git(listing);
  } else {
    const empty = mkdtempSync(join(tmpdir(), 'md-source-'));
    try {
      git(['init', '--quiet', empty]);
      stdout = git(['--git-dir', join(empty, '.git'), '--work-tree', repoRoot, ...listing]);
    } finally {
      rmSync(empty, { recursive: true, force: true, maxRetries: 5 });
    }
  }
  return stdout
    .toString('utf8')
    .split('\0')
    .filter((entry) => entry.length > 0);
}

/** Lists every tracked and non-ignored untracked file in `repoRoot` via git. */
export function listGitFiles(repoRoot: string): string[] {
  return gitListing(repoRoot, ['--cached', '--others', '--exclude-standard']);
}

/** Whether git records each tracked file in `repoRoot` as executable, whatever the disk says. */
function listGitExecutables(repoRoot: string): Map<string, boolean> {
  const executables = new Map<string, boolean>();
  // Each entry is `<mode> <object> <stage>\t<path>`.
  for (const entry of gitListing(repoRoot, ['--stage'])) {
    const tab = entry.indexOf('\t');
    if (tab > 0) executables.set(entry.slice(tab + 1), entry.startsWith(`${GIT_EXECUTABLE} `));
  }
  return executables;
}

/** Whether the file at `path` has an execute bit. Never on Windows, whose files have none. */
function hasExecuteBit(path: string): boolean {
  try {
    return (statSync(path).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** Whether `content` starts as a script does, with `#!`. */
function isScript(content: Uint8Array): boolean {
  return content[0] === 0x23 && content[1] === 0x21;
}

/**
 * Reads `repoRoot`'s working-tree files via git, less those the checkout keeps to itself
 * (`private-files.ts`, the parts of a file too), and writes their `.tgz` archive to `outputFile`.
 */
export function writeSourceArchive(repoRoot: string, outputFile: string): Buffer {
  const resolvedRoot = resolve(repoRoot);
  const resolvedOutput = resolve(outputFile);
  const kept = readPrivateFiles(resolvedRoot);
  const files = listGitFiles(resolvedRoot).filter((path) => privateEntry(path, kept) === undefined);
  const executables = listGitExecutables(resolvedRoot);

  const archive = createSourceArchive(
    files,
    (relPath) => {
      const fullPath = resolve(resolvedRoot, relPath);
      if (fullPath === resolvedOutput) return null;
      let content: Buffer;
      try {
        const stat = statSync(fullPath);
        if (!stat.isFile()) return null;
        content = readFileSync(fullPath);
      } catch {
        // A file tracked in git's index may be deleted on disk; skip it cleanly.
        return null;
      }
      return publicBytes(relPath, content, kept);
    },
    {
      // Git's record for a tracked file, since a Windows checkout keeps no execute bit on disk. One
      // git does not track (in a fresh repository, as the image build makes) keeps its own bit if
      // it is a script: a build context sent from Windows marks every file executable.
      isExecutable: (relPath, content) =>
        executables.get(relPath) ??
        (isScript(content) && hasExecuteBit(resolve(resolvedRoot, relPath))),
    },
  );

  const outDir = dirname(resolvedOutput);
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true });
  }
  writeFileSync(resolvedOutput, archive);
  return archive;
}

function main(): void {
  const [repoRoot, outputFile] = process.argv.slice(2);
  if (!repoRoot || !outputFile) {
    process.stderr.write('Usage: node tools/source-archive.ts <repository root> <output file>\n');
    process.exit(2);
  }
  try {
    const archive = writeSourceArchive(repoRoot, outputFile);
    process.stdout.write(`Wrote ${outputFile} (${archive.byteLength} bytes)\n`);
  } catch (error) {
    if (error instanceof SourceArchiveError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

if (import.meta.main) main();
