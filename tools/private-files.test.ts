import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PRIVATE_FILES,
  parsePrivateFiles,
  privateEntry,
  publicBytes,
  readPrivateFiles,
} from './private-files.ts';

const notes = { path: 'notes/', reason: 'plans' };
const tool = { path: 'tools/a.ts', reason: 'mine' };

describe('the files a checkout keeps to itself', () => {
  it('are a file, or everything under a folder', () => {
    const list = [notes, tool];
    expect(privateEntry('notes/a/b.md', list)).toBe(notes);
    expect(privateEntry('tools/a.ts', list)).toBe(tool);
    for (const path of [
      'tools/a.ts.txt',
      'tools/a.test.ts',
      'src/notes/a.md',
      'notes',
      'notes.md',
    ]) {
      expect(privateEntry(path, list), path).toBeUndefined();
    }
  });

  it('are none without a list', () => {
    const root = mkdtempSync(join(tmpdir(), 'md-private-'));
    try {
      expect(readPrivateFiles(root)).toEqual([]);
      mkdirSync(join(root, 'tools'));
      writeFileSync(join(root, PRIVATE_FILES), JSON.stringify([notes]));
      expect(readPrivateFiles(root)).toEqual([notes]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuse a list with a mistake in it', () => {
    const wrong = [
      '{}',
      '["notes/"]',
      '[null]',
      '[{ "path": "notes/" }]',
      '[{ "reason": "plans" }]',
    ];
    wrong.push('[{ "path": "", "reason": "plans" }]', '[{ "path": "notes/", "reason": "" }]');
    for (const text of wrong) {
      expect(() => parsePrivateFiles(text), text).toThrow(`${PRIVATE_FILES} is not a list`);
    }
    expect(() => parsePrivateFiles('[')).toThrow(SyntaxError);
  });
});

describe('what others get of a shared file', () => {
  const cut = (path: string, text: string) =>
    Buffer.from(publicBytes(path, Buffer.from(text), [notes])).toString('utf8');

  it('is all of it but the parts marked private, in any kind of comment', () => {
    expect(cut('a.ts', 'a\n  // private:start\nb\n  // private:end\nc\n')).toBe('a\nc\n');
    expect(cut('a.yaml', 'a\r\n# private:start\r\nb\r\n# private:end\r\nc')).toBe('a\r\nc');
    expect(cut('a.md', '<!-- private:start -->\nb\n<!-- private:end -->\nc\n')).toBe('c\n');
    const two = '// private:start\na\n// private:end\nb\n// private:start\nc\n// private:end\n';
    expect(cut('a.ts', two)).toBe('b\n');
  });

  it('is the very same bytes when nothing is marked, a picture’s too', () => {
    for (const bytes of [
      Buffer.from("const a = '// private:start';\n"),
      Buffer.from('a(); // private:start\n'),
      Buffer.from('private: yes\n'),
      Buffer.from([0x89, 0x50, 0xff, 0xfe, ...Buffer.from('private:')]),
    ]) {
      expect(publicBytes('a.ts', bytes, [notes])).toBe(bytes);
    }
  });

  it('is refused for a mark without its pair, which says where', () => {
    const start = '// private:start\n';
    const end = '// private:end\n';
    for (const [text, line] of [
      [`a\n${start}b\n`, 2],
      [`a\nb\n${end}`, 3],
      [`${start}a\n${start}${end}`, 3],
      [`${start}a\n${end}${end}`, 4],
    ] as const) {
      expect(() => cut('a.ts', text), text).toThrow(`a.ts:${line}: a private:`);
    }
  });

  it('is a lockfile without the private workspaces', () => {
    const lockfile = (...workspaces: string[]) =>
      [
        'importers:',
        ...workspaces.map(
          (path) => `  ${path}:\n    dependencies:\n      zod:\n        version: 1`,
        ),
        'packages:',
        "  'zod@1':\n    engines: {node: '>=1'}\n",
      ].join('\n\n');
    const all = lockfile('.', 'apps/web', 'notes/site/web', 'notes/site/server', 'tools');
    expect(cut('pnpm-lock.yaml', all)).toBe(lockfile('.', 'apps/web', 'tools'));
    expect(cut('other.yaml', all)).toBe(all);
  });
});
