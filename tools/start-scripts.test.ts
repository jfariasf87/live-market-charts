// Keeps the two start scripts in step: `start-dashboard.sh` (Linux, macOS) and
// `start-dashboard.bat` (Windows) list the same settings with the same defaults, ask for the
// Node.js version `package.json` names, and each has the line ends and mode its platform needs.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix, resolve, win32 } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const SH = 'start-dashboard.sh';
const BAT = 'start-dashboard.bat';
const sh = readFileSync(join(root, SH), 'utf8');
const bat = readFileSync(join(root, BAT), 'utf8');

const git = (...args: string[]): string =>
  execFileSync('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString(
    'utf8',
  );

/** The settings a script's header lists, in order. */
function settings(script: string, comment: string): string[] {
  const listed = new RegExp(`^${comment}\\s+(MD_[A-Z_]+)\\s{2,}`, 'gm');
  return [...script.matchAll(listed)].map((match) => match[1] ?? '');
}

/** The defaults a script sets, by variable. */
function defaults(script: string, pattern: RegExp): Record<string, string> {
  return Object.fromEntries([...script.matchAll(pattern)].map((match) => [match[1], match[2]]));
}

/** The oldest Node.js a script lets through, as `major.minor`. */
function oldestNode(script: string): string {
  const check = /major > (\d+) \|\| \(major === (\d+) && minor >= (\d+)\)/.exec(script);
  expect(check, 'the Node.js version check').not.toBeNull();
  expect(check?.[1]).toBe(check?.[2]);
  return `${check?.[2]}.${check?.[3]}`;
}

describe('the start scripts', () => {
  it('list the same settings', () => {
    const names = ['MD_DATA_DIR', 'MD_PORT', 'MD_HOST', 'MD_LOG_LEVEL', 'MD_OPEN_BROWSER'];
    expect(settings(sh, '#')).toEqual(names);
    expect(settings(bat, 'rem')).toEqual(names);
  });

  it('default to the same port, log level and data folder in the home folder', () => {
    const fromSh = defaults(sh, /^: "\$\{(MD_\w+):=([^}]*)\}"$/gm);
    const fromBat = defaults(bat, /^if not defined (MD_\w+) set "\1=([^"]*)"\r?$/gm);
    expect(fromSh).toEqual({ MD_PORT: '8080', MD_LOG_LEVEL: 'warn' });
    expect(fromBat).toEqual({ ...fromSh, MD_DATA_DIR: expect.any(String) });
    const shData = /^ {2}MD_DATA_DIR="\$HOME\/([^"]+)"$/m.exec(sh)?.[1];
    expect(shData).toBe('md-data');
    expect(win32.basename(fromBat.MD_DATA_DIR ?? '')).toBe(posix.basename(shData ?? ''));
  });

  it('ask for the Node.js version package.json names', () => {
    const engines = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).engines.node;
    expect(engines).toMatch(/^>=\d+\.\d+$/);
    expect(oldestNode(sh)).toBe(engines.slice(2));
    expect(oldestNode(bat)).toBe(engines.slice(2));
  });

  it('check out with LF on Linux and macOS, and CRLF for cmd.exe', () => {
    expect(git('check-attr', 'eol', '--', SH, BAT)).toBe(`${SH}: eol: lf\n${BAT}: eol: crlf\n`);
    expect(sh).not.toContain('\r');
    expect(
      bat
        .split('\n')
        .slice(0, -1)
        .every((line) => line.endsWith('\r')),
    ).toBe(true);
  });

  it('can run the POSIX one as a program', () => {
    expect(git('ls-files', '--stage', '--', SH)).toMatch(/^100755 /);
  });
});
