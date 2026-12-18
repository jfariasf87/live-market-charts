// The files a checkout keeps to itself, when it has a list of them (`tools/private-files.json`):
// its offered source (`source-archive.ts`) and the checks on what others read leave them out, and
// cut what a shared file says only for them (`publicBytes`). Without a list, nothing is private.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PrivateFile {
  /** From the repository root, with `/`: a file, or a folder when it ends with `/`. */
  readonly path: string;
  readonly reason: string;
}

/** The list's place, from the repository root. */
export const PRIVATE_FILES = 'tools/private-files.json';

function isEntry(value: unknown): value is PrivateFile {
  if (typeof value !== 'object' || value === null) return false;
  const { path, reason } = value as Partial<Record<keyof PrivateFile, unknown>>;
  return typeof path === 'string' && path !== '' && typeof reason === 'string' && reason !== '';
}

/** Reads a list's text. Throws on anything but a list: a mistake in it must not publish a file. */
export function parsePrivateFiles(text: string): PrivateFile[] {
  const list: unknown = JSON.parse(text);
  if (!Array.isArray(list) || !list.every(isEntry)) {
    throw new TypeError(`${PRIVATE_FILES} is not a list of { "path", "reason" }.`);
  }
  return list;
}

/** The list of the checkout in `root`, as it is on disk; empty when there is none. */
export function readPrivateFiles(root: string): PrivateFile[] {
  const file = join(root, PRIVATE_FILES);
  return existsSync(file) ? parsePrivateFiles(readFileSync(file, 'utf8')) : [];
}

/** The entry that keeps `path` private, if one does. */
export function privateEntry(path: string, list: readonly PrivateFile[]): PrivateFile | undefined {
  return list.find((entry) =>
    entry.path.endsWith('/') ? path.startsWith(entry.path) : path === entry.path,
  );
}

const LOCKFILE = 'pnpm-lock.yaml';

/** A line that is only a comment, starting or ending a part for this checkout alone. */
const CUT = /^\s*(?:\/\/|#|<!--)\s*private:\s*(start|end)\s*(?:-->)?\s*$/;

/** `text` less what is between its `private:start` and `private:end`. Throws on an odd one. */
function cutMarked(path: string, text: string): string {
  const open: string[] = [];
  let since = 0;
  for (const [index, line] of text.split('\n').entries()) {
    const mark = CUT.exec(line)?.[1];
    if (mark === undefined) {
      if (since === 0) open.push(line);
      continue;
    }
    if ((mark === 'start') !== (since === 0)) {
      throw new TypeError(`${path}:${index + 1}: a private:${mark} without its pair.`);
    }
    since = mark === 'start' ? index + 1 : 0;
  }
  if (since !== 0) throw new TypeError(`${path}:${since}: a private:start without its pair.`);
  return open.join('\n');
}

/** The lockfile less the private workspaces, as pnpm writes it where they are not. */
function cutWorkspaces(lockfile: string, list: readonly PrivateFile[]): string {
  return lockfile.replace(
    /^ {2}([^\s:'"]+):\n(?:(?: {4}.*)?\n)+/gm,
    (block: string, workspace: string) =>
      privateEntry(`${workspace}/`, list) === undefined ? block : '',
  );
}

/** A public file's content as others get it: the same bytes, unless part of it is private. */
export function publicBytes(
  path: string,
  bytes: Uint8Array,
  list: readonly PrivateFile[],
): Uint8Array {
  const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (path === LOCKFILE) return Buffer.from(cutWorkspaces(content.toString('utf8'), list));
  if (!content.includes('private:')) return bytes;
  const text = content.toString('utf8');
  const open = cutMarked(path, text);
  return open === text ? bytes : Buffer.from(open);
}
