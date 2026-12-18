// Checks that no tracked file assumes Windows: no drive letter, no backslash path, no Windows folder
// variable (`%USERPROFILE%`), and no Windows-only script without a POSIX twin. Pure over an
// in-memory list of files, so tests can plant violations; `trackedFiles` reads the repository's.
//
// Windows scripts (`.bat`, `.cmd`, `.ps1`) are written for Windows, so their text is not checked;
// each must have a `.sh` twin next to it instead. Code that has to handle Windows paths builds them
// with `path.win32`, or is listed in `EXCEPTIONS` with the reason. What a checkout keeps to itself
// (`private-files.ts`) is not checked.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateEntry, readPrivateFiles } from './private-files.ts';

export interface TrackedFile {
  /** From the repository root, with `/` (as git lists it). */
  readonly path: string;
  readonly text: string;
}

export type FindingKind =
  | 'drive_letter'
  | 'backslash_path'
  | 'windows_variable'
  | 'no_posix_twin'
  | 'stale_exception';

export interface Finding {
  readonly kind: FindingKind;
  readonly path: string;
  /** 1-based; 0 for a finding about a whole file or exception. */
  readonly line: number;
  readonly text: string;
}

export interface Exception {
  /** A file, or a folder when it ends with `/`. */
  readonly path: string;
  /** Only this text in the file, exactly as a finding names it; without it, the whole file. */
  readonly text?: string;
  readonly reason: string;
}

/** What the check leaves out, and why. Each must still leave something out. */
export const EXCEPTIONS: readonly Exception[] = [
  { path: 'tools/portable-paths.ts', reason: 'this check: its comments name what it finds' },
  { path: 'tools/portable-paths.test.ts', reason: 'the cases this check is shown to find' },
  {
    path: 'apps/server/src/http/http.test.ts',
    text: String.raw`..\\secret.txt`,
    reason: 'a request the static server refuses on every platform: a climb out with a backslash',
  },
  {
    path: 'tools/mutate/plugin.test.ts',
    text: 'C:/',
    reason: 'module ids as Vite writes them on Windows key the same as the file they name',
  },
  {
    path: 'tools/mutate/plugin.test.ts',
    text: String.raw`c:\\`,
    reason: 'module ids as Vite writes them on Windows key the same as the file they name',
  },
  {
    path: 'packages/core/src/portfolio/csv/csv.mutate.json',
    text: String.raw`@\\t\\r`,
    reason: 'a regular expression’s characters (an at sign, a tab, a carriage return), not a path',
  },
];

const WINDOWS_SCRIPT = /\.(?:bat|cmd|ps1)$/i;

/** Files whose strings escape a backslash as `\\`: a single one there starts an escape. */
const CODE = /\.(?:[cm]?[jt]sx?|json|jsonc)$/i;

/** A drive, as Windows (`C:\`, `C:/`), Git Bash (`/c/Users`) or WSL (`/mnt/c/Users`) write it. */
const DRIVE =
  /(?<![\w\\])[A-Za-z]:(?:\\{1,2}|\/)(?=[\w.~%$@-])|(?<![\w.~-])\/(?:mnt\/)?[A-Za-z]\/(?:Users|Windows|Program Files)\//g;

const WINDOWS_FOLDERS = String.raw`USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|HOMEDRIVE|HOMEPATH|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|SYSTEMROOT|WINDIR`;

/**
 * A Windows folder variable, as cmd (`%USERPROFILE%`), PowerShell (`$env:USERPROFILE`) or code
 * (`process.env.USERPROFILE`) read it.
 */
const VARIABLE = new RegExp(
  String.raw`%(?:${WINDOWS_FOLDERS})%|(?:\$env:|\benv\.)(?:${WINDOWS_FOLDERS})\b`,
  'gi',
);

const START = String.raw`(?<![\w.@~\\-])`;
const FIRST = String.raw`(?:\.\.?|~|[\w@-][\w.@~-]*)`;
const NEXT = String.raw`(?:\.\.|[\w@~-][\w.@~-]*)`;
const NAME = String.raw`[\w@~-][\w.@~-]*`;
const EXTENSION = String.raw`\.(?:[cm]?[jt]sx?|json|ya?ml|md|sh|bat|cmd|ps1|txt|log|html|css|sqlite|key|tgz|exe|wasm|lock)(?![\w.])`;
const FOLDER = String.raw`(?:apps|packages|tools|docs|docker|e2e|node_modules|dist|src|\.\.)`;

/**
 * A path with backslashes between its names: three names or more, two ending in a file's
 * extension, or a repository folder (or `..`) and a name. `separator` is how a backslash is
 * written: once or twice in plain text, twice in code.
 */
function backslashPath(separator: string): RegExp {
  return new RegExp(
    [
      `${START}${FIRST}(?:${separator}${NEXT}){2,}`,
      `${START}${FIRST}(?:${separator}${NEXT})*${separator}${NAME}${EXTENSION}`,
      String.raw`${START}${FOLDER}${separator}\.?${NAME}`,
    ].join('|'),
    'g',
  );
}

const CODE_BACKSLASH_PATH = backslashPath(String.raw`\\\\`);
const TEXT_BACKSLASH_PATH = backslashPath(String.raw`\\{1,2}`);

function covers(exception: Exception, path: string): boolean {
  return exception.path.endsWith('/') ? path.startsWith(exception.path) : path === exception.path;
}

function matchesOf(line: string, pattern: RegExp): string[] {
  return [...line.matchAll(pattern)].map((match) => match[0]);
}

function scan(file: TrackedFile, paths: ReadonlySet<string>): Finding[] {
  if (WINDOWS_SCRIPT.test(file.path)) {
    const twin = file.path.replace(WINDOWS_SCRIPT, '.sh');
    return paths.has(twin) ? [] : [{ kind: 'no_posix_twin', path: file.path, line: 0, text: twin }];
  }
  const backslash = CODE.test(file.path) ? CODE_BACKSLASH_PATH : TEXT_BACKSLASH_PATH;
  const findings: Finding[] = [];
  file.text.split('\n').forEach((line, index) => {
    const at = { path: file.path, line: index + 1 };
    for (const text of matchesOf(line, DRIVE)) findings.push({ kind: 'drive_letter', ...at, text });
    for (const text of matchesOf(line, VARIABLE)) {
      findings.push({ kind: 'windows_variable', ...at, text });
    }
    for (const text of matchesOf(line, backslash)) {
      findings.push({ kind: 'backslash_path', ...at, text });
    }
  });
  return findings;
}

/** The Windows assumptions in `files`, leaving out what `exceptions` covers. */
export function findWindowsAssumptions(
  files: readonly TrackedFile[],
  exceptions: readonly Exception[] = EXCEPTIONS,
): Finding[] {
  const paths = new Set(files.map((file) => file.path));
  const used = new Set<Exception>();
  const findings: Finding[] = [];
  for (const file of files) {
    const whole = exceptions.find((each) => each.text === undefined && covers(each, file.path));
    if (whole !== undefined) {
      used.add(whole);
      continue;
    }
    for (const finding of scan(file, paths)) {
      const excepted = exceptions.find(
        (each) => each.text === finding.text && covers(each, finding.path),
      );
      if (excepted === undefined) findings.push(finding);
      else used.add(excepted);
    }
  }
  for (const exception of exceptions) {
    if (!used.has(exception)) {
      findings.push({
        kind: 'stale_exception',
        path: exception.path,
        line: 0,
        text: exception.text ?? '',
      });
    }
  }
  return findings;
}

/** Git's test for a binary file: a NUL byte in its first 8000. */
function isBinary(bytes: Buffer): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

/** The text files git tracks in `root`, as they are in the working tree, less its private ones. */
export function trackedFiles(root: string): TrackedFile[] {
  const listed = execFileSync('git', ['-C', root, 'ls-files', '-z'], {
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const kept = readPrivateFiles(root);
  const files: TrackedFile[] = [];
  for (const path of listed.toString('utf8').split('\0')) {
    if (path === '' || privateEntry(path, kept) !== undefined) continue;
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(root, path));
    } catch {
      // Deleted in the working tree and not yet in the index.
      continue;
    }
    if (!isBinary(bytes)) files.push({ path, text: bytes.toString('utf8') });
  }
  return files;
}
