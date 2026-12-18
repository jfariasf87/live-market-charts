// Reads the test command of a mutation config: the runner starts Vitest itself, so it needs what
// the command says (which package, which test filters), not the command.

/** What a test command runs, or why the runner cannot run it. */
export type TestCommand =
  | {
      readonly kind: 'vitest';
      /** The workspace package pnpm's `--filter` names: Vitest runs in its directory. */
      readonly packageName: string | null;
      readonly filters: readonly string[];
    }
  | { readonly kind: 'unreadable'; readonly message: string };

/** What may stand before `vitest run`, besides pnpm's `--filter`. */
const LAUNCHERS: ReadonlySet<string> = new Set(['corepack', 'pnpm', 'npx', 'exec']);

/**
 * Reads `[corepack] pnpm [--filter <package>] exec vitest run <filters…>` or
 * `npx vitest run <filters…>`. Anything else (another program, an option of Vitest, a pattern for
 * `--filter`) is refused: a guess would run other tests than the command does.
 */
export function readTestCommand(test: string): TestCommand {
  const words = test.split(/\s+/).filter((word) => word !== '');
  const at = words.indexOf('vitest');
  if (at < 0 || words[at + 1] !== 'run') {
    return { kind: 'unreadable', message: 'It is not a `vitest run`.' };
  }
  let packageName: string | null = null;
  const before = words.slice(0, at);
  for (let index = 0; index < before.length; index += 1) {
    const word = before[index] ?? '';
    if (word === '--filter' || word === '-F') {
      index += 1;
      packageName = before[index] ?? '';
    } else if (word.startsWith('--filter=')) {
      packageName = word.slice('--filter='.length);
    } else if (!LAUNCHERS.has(word)) {
      return { kind: 'unreadable', message: `\`${word}\` is not understood.` };
    }
  }
  if (packageName !== null && (LAUNCHERS.has(packageName) || !/^[\w@/.-]+$/.test(packageName))) {
    return { kind: 'unreadable', message: '`--filter` must name one package.' };
  }
  const filters = words.slice(at + 2);
  const option = filters.find((word) => word.startsWith('-'));
  if (option !== undefined) {
    return {
      kind: 'unreadable',
      message: `The option \`${option}\` of Vitest is not carried over.`,
    };
  }
  return { kind: 'vitest', packageName, filters };
}
