import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { applyMutant, mutantPlugin, pathKey } from './plugin.ts';

const dir = mkdtempSync(join(tmpdir(), 'md-mutant-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A source file on disk holding `code`, and the id Vite would know it by (always with `/`). */
function source(name: string, code: string): { file: string; id: string } {
  const file = join(dir, name);
  writeFileSync(file, code);
  return { file, id: file.split(sep).join('/') };
}

describe('a mutant', () => {
  const mutant = { file: join(dir, 'feed.ts'), from: 'a > b', to: 'a >= b' };

  it('replaces its text', () => {
    expect(applyMutant('if (a > b) return;', mutant)).toBe('if (a >= b) return;');
  });

  it('replaces its text with nothing', () => {
    expect(applyMutant('x;\nif (a > b) return;\ny;', { ...mutant, from: 'x;\n', to: '' })).toBe(
      'if (a > b) return;\ny;',
    );
  });

  it('refuses text that is missing or there twice', () => {
    expect(() => applyMutant('if (a < b) return;', mutant)).toThrow(/occurs 0 times/);
    expect(() => applyMutant('a > b; a > b;', mutant)).toThrow(/occurs 2 times/);
  });

  it('keys a module id as the path on disk: no query, either slash, any case', () => {
    expect(pathKey('C:/Repo/src/feed.ts?v=12')).toBe(pathKey('c:\\repo\\SRC\\feed.ts'));
    expect(pathKey('C:/repo/src/feed.test.ts')).not.toBe(pathKey('C:/repo/src/feed.ts'));
  });
});

describe('the mutant plugin', () => {
  it('loads its file mutated, from the source on disk, before any other plugin', () => {
    const { file, id } = source('feed.ts', 'x(a > b)');
    const { plugin, trace } = mutantPlugin({ file, from: 'a > b', to: 'a >= b' });
    expect(plugin.enforce).toBe('pre');
    expect(plugin.load(id)).toEqual({ code: 'x(a >= b)', map: null });
    expect(plugin.transform('x(a >= b)', id)).toBeNull();
    expect(trace).toEqual({ applied: 1, problem: null });
  });

  it('leaves every other file to Vite', () => {
    const { file } = source('held.ts', 'x(a > b)');
    const other = source('other.ts', 'y(a > b)');
    const { plugin, trace } = mutantPlugin({ file, from: 'a > b', to: 'a >= b' });
    expect(plugin.load(other.id)).toBeNull();
    expect(plugin.transform('y(a > b)', other.id)).toBeNull();
    expect(trace).toEqual({ applied: 0, problem: null });
  });

  it('loads nothing in a control run', () => {
    const { id } = source('clean.ts', 'x(a > b)');
    const { plugin, trace } = mutantPlugin(null);
    expect(plugin.load(id)).toBeNull();
    expect(plugin.transform('x(a > b)', id)).toBeNull();
    expect(trace).toEqual({ applied: 0, problem: null });
  });

  it('says so when the text is no longer in the file once', () => {
    const { file, id } = source('moved.ts', 'x(a < b)');
    const { plugin, trace } = mutantPlugin({ file, from: 'a > b', to: 'a >= b' });
    expect(() => plugin.load(id)).toThrow(/occurs 0 times/);
    expect(trace.applied).toBe(0);
    expect(trace.problem).toMatch(/occurs 0 times/);
  });

  it('says so when the file is loaded another way, which it cannot mutate', () => {
    const { file, id } = source('raw.ts', 'x(a > b)');
    const { plugin, trace } = mutantPlugin({ file, from: 'a > b', to: 'a >= b' });
    expect(plugin.load(`${id}?raw`)).toBeNull();
    expect(trace).toEqual({
      applied: 0,
      problem: `The file is also loaded as ${id}?raw, which is not mutated.`,
    });
  });

  it('says so when another plugin loaded the file first', () => {
    const { file, id } = source('taken.ts', 'x(a > b)');
    const { plugin, trace } = mutantPlugin({ file, from: 'a > b', to: 'a >= b' });
    expect(plugin.transform('x(a > b)', id)).toBeNull();
    expect(trace).toEqual({
      applied: 0,
      problem: `Another plugin loads ${id}, so the mutant is not applied.`,
    });
  });
});
