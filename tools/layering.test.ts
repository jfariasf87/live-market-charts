import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  callsToFixed,
  findViolations,
  importsOf,
  loadWorkspaces,
  packageOf,
  type Workspace,
} from './layering.ts';

const repoRoot = resolve(import.meta.dirname, '..');

function workspace(name: string, files: Workspace['files'], deps: string[] = []): Workspace {
  const dir = join(repoRoot, 'packages', name.replace('@md/', ''));
  return { name, dir, dependencies: deps, devDependencies: [], files };
}

const prod = (dir: string, text: string) => ({
  path: join(dir, 'src', 'a.ts'),
  text,
  isTest: false,
});

describe('layering', () => {
  // It reads every source file, which takes a while the first time.
  it('the repository has no layering violations', { timeout: 60_000 }, () => {
    expect(findViolations(loadWorkspaces(repoRoot))).toEqual([]);
  });

  it('flags core importing react', () => {
    const core = workspace('@md/core', []);
    const planted = { ...core, files: [prod(core.dir, "import { useState } from 'react';")] };
    expect(findViolations([planted]).map((v) => v.message)).toEqual([
      'may not import external package react',
    ]);
  });

  it('flags core importing a layer above it', () => {
    const core = workspace('@md/core', []);
    const planted = { ...core, files: [prod(core.dir, "import type { X } from '@md/chart/api';")] };
    expect(findViolations([planted]).map((v) => v.message)).toEqual(['may not import @md/chart']);
  });

  it('flags a Node built-in in a pure package but not in its tests', () => {
    const protocol = workspace('@md/protocol', []);
    const planted = {
      ...protocol,
      files: [
        prod(protocol.dir, "import { readFileSync } from 'node:fs';"),
        { path: join(protocol.dir, 'src', 'a.test.ts'), text: "import 'node:fs';", isTest: true },
      ],
    };
    expect(findViolations([planted]).map((v) => v.message)).toEqual([
      'may not import Node built-in node:fs',
    ]);
  });

  it('flags a relative import into another workspace', () => {
    const chart = workspace('@md/chart', []);
    const planted = {
      ...chart,
      files: [prod(chart.dir, "import '../../core/src/market/index.ts';")],
    };
    expect(findViolations([planted]).map((v) => v.message)).toEqual([
      'reaches outside its workspace: ../../core/src/market/index.ts',
    ]);
  });

  it('flags a package.json dependency on a forbidden workspace', () => {
    const planted = workspace('@md/core', [], ['@md/server']);
    expect(findViolations([planted]).map((v) => v.message)).toEqual([
      'may not depend on @md/server',
    ]);
  });

  it('reads import specifiers and package names', () => {
    const text = [
      "import type { A } from '@md/protocol/pine';",
      "export { b } from './b.ts';",
      "import 'side-effect';",
      "const c = await import('@scope/pkg/sub');",
      "// import 'commented-out';",
    ].join('\n');
    expect(importsOf(text).sort()).toEqual(
      ['./b.ts', '@md/protocol/pine', '@scope/pkg/sub', 'side-effect'].sort(),
    );
    expect(packageOf('@scope/pkg/sub')).toBe('@scope/pkg');
    expect(packageOf('zod/mini')).toBe('zod');
  });

  it('flags a toFixed call, an interpolated one too, but not one in a string or a comment', () => {
    expect(callsToFixed('const a = price.toFixed(2);')).toBe(true);
    expect(callsToFixed('const a = maybe?.toFixed(2);')).toBe(true);
    expect(callsToFixed('const a = `took ${seconds.toFixed(2)} s`;')).toBe(true);
    expect(callsToFixed('const a = `${`${inner.toFixed(1)}`}`;')).toBe(true);
    expect(callsToFixed("const a = 'price.toFixed(2)'; // value.toFixed(2)")).toBe(false);
    expect(callsToFixed('/* toFixed(2) rounds ties up */ const toFixed = 1;')).toBe(false);
  });

  it('flags toFixed in source, but not in tests or in fixed() itself', () => {
    const workspace = (path: string, isTest: boolean): Workspace => ({
      name: '@md/core',
      dir: '/repo/packages/core',
      dependencies: ['@md/protocol'],
      devDependencies: [],
      files: [{ path, text: 'export const x = (1.5).toFixed(0);', isTest }],
    });
    expect(
      findViolations([workspace('/repo/packages/core/src/paper/types/index.ts', false)]),
    ).toEqual([
      {
        workspace: '@md/core',
        file: '/repo/packages/core/src/paper/types/index.ts',
        message:
          'calls toFixed, which rounds a tie away from zero: use fixed() from @md/core/format',
      },
    ]);
    expect(
      findViolations([workspace('/repo/packages/core/src/paper/types/index.test.ts', true)]),
    ).toEqual([]);
    expect(findViolations([workspace('/repo/packages/core/src/format/fixed.ts', false)])).toEqual(
      [],
    );
  });

  it('ignores import-like text inside strings, templates and comments', () => {
    const text = [
      'const s = "import { a } from \'react\'";',
      `const t = \`import('left-pad') \${'from'} 'x'\`;`,
      "/* import 'block-comment'; */",
      "import { real } from 'real-one';",
    ].join('\n');
    expect(importsOf(text)).toEqual(['real-one']);
  });

  it('keeps its place across regular expressions that contain quotes', () => {
    const text = [
      'const quotes = /[\'"`]/g;',
      'const ratio = total / count / 2;',
      "import { after } from 'after-regex';",
    ].join('\n');
    expect(importsOf(text)).toEqual(['after-regex']);
  });
});
