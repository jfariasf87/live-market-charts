import { describe, expect, it } from 'vitest';
import { readTestCommand } from './command.ts';

describe('the test command of a mutation config', () => {
  it('reads the filters of a Vitest run in the config’s directory', () => {
    expect(readTestCommand('pnpm exec vitest run src/features/chart')).toEqual({
      kind: 'vitest',
      packageName: null,
      filters: ['src/features/chart'],
    });
    expect(readTestCommand('npx vitest run src/pine src/series')).toEqual({
      kind: 'vitest',
      packageName: null,
      filters: ['src/pine', 'src/series'],
    });
    expect(readTestCommand('corepack pnpm exec vitest run a.test.ts')).toEqual({
      kind: 'vitest',
      packageName: null,
      filters: ['a.test.ts'],
    });
  });

  it('reads a run of every test', () => {
    expect(readTestCommand('  pnpm exec vitest run ')).toEqual({
      kind: 'vitest',
      packageName: null,
      filters: [],
    });
  });

  it('reads the package pnpm’s --filter names, in each spelling', () => {
    const run = { kind: 'vitest', packageName: '@md/chart', filters: ['src/crosshair'] };
    expect(readTestCommand('pnpm --filter @md/chart exec vitest run src/crosshair')).toEqual(run);
    expect(readTestCommand('pnpm --filter=@md/chart exec vitest run src/crosshair')).toEqual(run);
    expect(readTestCommand('pnpm -F @md/chart exec vitest run src/crosshair')).toEqual(run);
  });

  it('refuses a command that is not a Vitest run', () => {
    expect(readTestCommand('cargo test')).toEqual({
      kind: 'unreadable',
      message: 'It is not a `vitest run`.',
    });
    expect(readTestCommand('pnpm exec vitest src/a')).toMatchObject({ kind: 'unreadable' });
    expect(readTestCommand('')).toMatchObject({ kind: 'unreadable' });
  });

  it('refuses what it would have to guess at', () => {
    expect(readTestCommand('cd apps/web && pnpm exec vitest run src')).toEqual({
      kind: 'unreadable',
      message: '`cd` is not understood.',
    });
    expect(readTestCommand('pnpm exec vitest run src -t refill')).toEqual({
      kind: 'unreadable',
      message: 'The option `-t` of Vitest is not carried over.',
    });
    expect(readTestCommand('pnpm --filter @md/* exec vitest run src')).toEqual({
      kind: 'unreadable',
      message: '`--filter` must name one package.',
    });
    expect(readTestCommand('pnpm --filter exec vitest run src')).toMatchObject({
      kind: 'unreadable',
    });
  });
});
