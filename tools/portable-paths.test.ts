import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type Exception,
  type Finding,
  findWindowsAssumptions,
  type TrackedFile,
  trackedFiles,
} from './portable-paths.ts';
import { PRIVATE_FILES } from './private-files.ts';

const repoRoot = resolve(import.meta.dirname, '..');

/** The findings in `files`, with no exceptions, as `kind text` (or `kind path` for a whole file). */
function found(files: readonly TrackedFile[], exceptions: readonly Exception[] = []): string[] {
  return findWindowsAssumptions(files, exceptions).map(
    (finding: Finding) => `${finding.kind} ${finding.line === 0 ? finding.path : finding.text}`,
  );
}

const file = (path: string, text: string): TrackedFile => ({ path, text });

describe('no tracked file assumes Windows', () => {
  // It reads every tracked file, which takes a while the first time.
  it('the repository has no drive letter, backslash path or Windows folder variable', {
    timeout: 60_000,
  }, () => {
    expect(findWindowsAssumptions(trackedFiles(repoRoot))).toEqual([]);
  });

  it('finds a drive letter, as Windows, Git Bash and WSL write it', () => {
    expect(
      found([
        file('apps/server/src/a.ts', "const data = 'C:\\\\Users\\\\me\\\\md-data';"),
        file('docs/a.md', 'Clone it to `D:\\code` or `c:/code`.'),
        file('tools/a.sh', 'cd /c/Users/me && ls /mnt/d/Program Files/'),
      ]),
    ).toEqual([
      'drive_letter C:\\\\',
      'drive_letter D:\\',
      'drive_letter c:/',
      'drive_letter /c/Users/',
      'drive_letter /mnt/d/Program Files/',
    ]);
  });

  it('finds a backslash path, in code where a backslash is written twice', () => {
    expect(
      found([
        file('apps/server/src/a.ts', "join(root, 'apps\\\\server\\\\data');"),
        file('apps/server/src/b.ts', "spawn(process.execPath, ['src\\\\main.ts']);"),
        file('apps/server/src/c.json', '{ "web": "..\\\\web\\\\dist" }'),
        file('apps/server/src/d.ts', "readFileSync('fixtures\\\\btc.json');"),
        file('docs/a.md', 'Then `cd apps\\server` and `node src\\main.ts`.'),
        file('docs/b.md', 'Leave `node_modules\\.bin` alone.'),
        file('docs/c.md', "Not `join(root, 'apps\\\\web\\\\dist')`."),
      ]),
    ).toEqual([
      'backslash_path apps\\\\server\\\\data',
      'backslash_path src\\\\main.ts',
      'backslash_path ..\\\\web\\\\dist',
      'backslash_path fixtures\\\\btc.json',
      'backslash_path apps\\server',
      'backslash_path src\\main.ts',
      'backslash_path node_modules\\.bin',
      'backslash_path apps\\\\web\\\\dist',
    ]);
  });

  it('finds a Windows folder variable, as cmd, PowerShell and code read it', () => {
    expect(
      found([
        file('docs/a.md', 'Data lives in `%USERPROFILE%\\md-data`, logs in %Temp%.'),
        file('docs/b.md', 'Run `cd $env:LOCALAPPDATA` first.'),
        file('apps/server/src/a.ts', 'const home = process.env.USERPROFILE ?? process.env.HOME;'),
      ]),
    ).toEqual([
      'windows_variable %USERPROFILE%',
      'windows_variable %Temp%',
      'windows_variable $env:LOCALAPPDATA',
      'windows_variable env.USERPROFILE',
    ]);
  });

  it('leaves escapes, regular expressions, URLs and other colons alone', () => {
    expect(
      found([
        file(
          'packages/a.test.ts',
          "expect(label).toMatch(/^\\d\\d:\\d\\d$/); split('a\\nb\\ncd\\nef');",
        ),
        file('packages/b.test.ts', "lex('a = \"line\\\\nnext\"'); x.replaceAll('\\\\', '/');"),
        file('packages/c.ts', '/\\brequest\\.security\\s*\\(/.test(source); const x = a ? b : c;'),
        file(
          'apps/a.json',
          '[".replace(/^[.\\\\s]+$/g)", "/^assets\\\\/pine\\\\.worker-[\\\\w-]+\\\\.js$/"]',
        ),
        file('apps/b.json', '["^md\\\\.data\\\\.json$", "ab\\ncd\\nef"]'),
        file('docs/a.md', 'See <https://example.com/a/b>, `ftp://x`, `caddy:/data` and 100% \\*.'),
        file(
          'docker/a.yaml',
          'volumes:\n  - md-tailscale:/var/lib/tailscale\n  - ./Caddyfile:/etc/c:ro',
        ),
        file('tools/a.sh', 'printf \'%s\\n\' "$x" \\\n  && echo "\\$HOME/md-data"'),
      ]),
    ).toEqual([]);
  });

  it('needs a POSIX twin for a Windows script, whose own text is not checked', () => {
    const bat = file('start.bat', 'set "DATA=%USERPROFILE%\\md-data"\r\ncd apps\\server\r\n');
    expect(found([bat])).toEqual(['no_posix_twin start.bat']);
    expect(found([bat, file('start.sh', '#!/bin/sh\n')])).toEqual([]);
    expect(found([file('tools/run.ps1', 'Get-Item'), file('tools/run.cmd', 'dir')])).toEqual([
      'no_posix_twin tools/run.ps1',
      'no_posix_twin tools/run.cmd',
    ]);
  });

  it('leaves out an excepted folder or file, and only the excepted text of a file', () => {
    const files = [
      file('notes/plans/a.md', 'Work in `C:\\code\\trees\\a`.'),
      file('tools/w.ps1', 'Get-Item'),
      file('apps/a.test.ts', "refuses('/..\\\\secret.txt'); open('C:/x');"),
    ];
    const exceptions = [
      { path: 'notes/plans/', reason: 'notes' },
      { path: 'tools/w.ps1', reason: 'a tool for Windows' },
      { path: 'apps/a.test.ts', text: '..\\\\secret.txt', reason: 'an attack' },
    ];
    expect(found(files, exceptions)).toEqual(['drive_letter C:/']);
    expect(found(files)).toEqual([
      'drive_letter C:\\',
      'no_posix_twin tools/w.ps1',
      'drive_letter C:/',
      'backslash_path ..\\\\secret.txt',
    ]);
  });

  it('reports an exception that no longer leaves anything out', () => {
    const files = [file('apps/a.ts', 'export const a = 1;')];
    const exceptions = [
      { path: 'tools/old/', reason: 'moved out' },
      { path: 'apps/a.ts', text: 'C:/', reason: 'fixed since' },
    ];
    expect(found(files, exceptions)).toEqual([
      'stale_exception tools/old/',
      'stale_exception apps/a.ts',
    ]);
  });

  it('reads the text files git tracks, as the working tree has them', () => {
    const repo = mkdtempSync(join(tmpdir(), 'md-portable-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
      git('init', '--quiet');
      writeFileSync(join(repo, 'a.md'), 'added');
      writeFileSync(join(repo, 'b.png'), Buffer.from([0x89, 0x50, 0x00, 0x47]));
      writeFileSync(join(repo, 'gone.md'), 'deleted');
      git('add', 'a.md', 'b.png', 'gone.md');
      writeFileSync(join(repo, 'a.md'), 'edited');
      rmSync(join(repo, 'gone.md'));
      writeFileSync(join(repo, 'untracked.md'), 'C:\\code');
      expect(trackedFiles(repo)).toEqual([{ path: 'a.md', text: 'edited' }]);
      // What the checkout keeps to itself is not checked.
      mkdirSync(join(repo, 'tools'));
      writeFileSync(join(repo, PRIVATE_FILES), '[{ "path": "a.md", "reason": "notes" }]');
      expect(trackedFiles(repo)).toEqual([]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
