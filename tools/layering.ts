// Checks the workspace layering: which internal packages each workspace may depend on,
// which external packages the pure ones may import, and that no file reaches into another workspace
// by relative path. Pure over an in-memory description, so tests can plant violations.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export type SourceFile = { path: string; text: string; isTest: boolean };

export type Workspace = {
  name: string;
  dir: string;
  dependencies: readonly string[];
  devDependencies: readonly string[];
  files: readonly SourceFile[];
};

type Rule = {
  /** Internal packages allowed in production code (and in package.json dependencies). */
  internal: readonly string[];
  /** Extra internal packages allowed only in tests (and devDependencies). */
  testInternal?: readonly string[];
  /** When set, the only external packages production code may import. */
  external?: readonly string[];
  /** Whether production code may import Node built-ins (`node:*`). */
  node: boolean;
  /**
   * For an internal package listed here, the only subpaths code and tests may import it by (a
   * subpath and what lies under it: `contracts` admits `contracts/testing`); an empty list admits
   * none yet.
   */
  subpaths?: Readonly<Record<string, readonly string[]>>;
  /** The packages of `subpaths` whose subpaths match exactly, admitting nothing under them. */
  exactSubpaths?: readonly string[];
};

const TESTKIT = '@md/testkit';

/** The front-end packages (`@md/web`'s internal dependencies). */
const FRONT_END = [
  '@md/protocol',
  '@md/core',
  '@md/chart',
  '@md/drawings',
  '@md/pine-bridge',
  '@md/pine-lang',
  '@md/indicators',
] as const;

export const RULES: Readonly<Record<string, Rule>> = {
  '@md/protocol': { internal: [], external: ['zod'], node: false },
  '@md/testkit': { internal: ['@md/protocol'], external: ['fast-check'], node: false },
  '@md/core': { internal: ['@md/protocol'], external: [], node: false },
  '@md/providers': { internal: ['@md/protocol', '@md/core'], node: true },
  // PineTS (AGPL-3.0-only) runs Pine scripts; it is the only outside package the bridge may use.
  // pine-lang gives the bridge its lexer and scanner (`lexer/`, `scan/`), never its CodeMirror parts.
  '@md/pine-bridge': {
    internal: ['@md/protocol', '@md/core', '@md/pine-lang'],
    external: ['pinets'],
    node: true,
  },
  '@md/indicators': {
    internal: ['@md/protocol'],
    testInternal: ['@md/pine-bridge'],
    external: [],
    node: false,
  },
  '@md/pine-lang': { internal: ['@md/protocol'], node: false },
  '@md/chart': { internal: ['@md/protocol', '@md/core'], external: [], node: false },
  '@md/drawings': {
    internal: ['@md/protocol', '@md/core', '@md/chart'],
    external: [],
    node: false,
  },
  '@md/web': { internal: FRONT_END, node: false },
  '@md/server': {
    internal: ['@md/protocol', '@md/core', '@md/providers', '@md/pine-bridge', '@md/indicators'],
    node: true,
  },
  '@md/e2e': { internal: [], testInternal: ['@md/protocol'], node: true },
  // The tools are dev tooling: the parity harness feeds engines testkit's seeded candles.
  '@md/tools': {
    internal: ['@md/protocol', '@md/core', '@md/pine-bridge', '@md/testkit'],
    node: true,
  },
};

/** Packages every test file may import on top of its workspace's own allowances. */
const TEST_EXTERNALS = ['vitest', 'fast-check', '@playwright/test'];

export type Violation = { workspace: string; file?: string; message: string };

type Token = { kind: 'word' | 'string' | 'value' | 'punct'; text: string };

/** Keywords after which a `/` starts a regular expression rather than a division. */
const BEFORE_REGEX = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);

/**
 * Splits TypeScript into words, strings and punctuation, skipping comments, template literals and
 * regular expressions, so a specifier is only ever read from a real import, never from text that
 * merely looks like one inside a string.
 */
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const skipString = (quote: string): string => {
    let value = '';
    i += 1;
    while (i < source.length && source[i] !== quote) {
      if (source[i] === '\\') i += 1;
      value += source[i] ?? '';
      i += 1;
    }
    i += 1;
    return value;
  };
  const skipTemplate = (): void => {
    i += 1;
    while (i < source.length && source[i] !== '`') {
      if (source[i] === '\\') {
        i += 2;
      } else if (source[i] === '$' && source[i + 1] === '{') {
        i += 2;
        const start = i;
        let depth = 1;
        while (i < source.length && depth > 0) {
          const c = source[i];
          if (c === "'" || c === '"') skipString(c);
          else if (c === '`') skipTemplate();
          else {
            if (c === '{') depth += 1;
            if (c === '}') depth -= 1;
            i += 1;
          }
        }
        // An interpolation is code: a call inside `${…}` is still a call.
        tokens.push(...tokenize(source.slice(start, i - 1)));
      } else {
        i += 1;
      }
    }
    i += 1;
  };
  const regexAllowed = (): boolean => {
    const previous = tokens.at(-1);
    if (!previous) return true;
    if (previous.kind === 'word') return BEFORE_REGEX.has(previous.text);
    if (previous.kind !== 'punct') return false;
    return previous.text !== ')' && previous.text !== ']' && previous.text !== '}';
  };

  while (i < source.length) {
    const c = source[i] ?? '';
    const next = source[i + 1];
    if (/\s/.test(c)) {
      i += 1;
    } else if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
    } else if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
    } else if (c === "'" || c === '"') {
      tokens.push({ kind: 'string', text: skipString(c) });
    } else if (c === '`') {
      skipTemplate();
      tokens.push({ kind: 'value', text: '`' });
    } else if (c === '/' && regexAllowed()) {
      let inClass = false;
      i += 1;
      while (i < source.length && (inClass || source[i] !== '/')) {
        if (source[i] === '\\') i += 1;
        else if (source[i] === '[') inClass = true;
        else if (source[i] === ']') inClass = false;
        i += 1;
      }
      i += 1;
      while (/[a-z]/i.test(source[i] ?? '')) i += 1;
      tokens.push({ kind: 'value', text: '/' });
    } else if (/[A-Za-z_$]/.test(c)) {
      const start = i;
      while (/[\w$]/.test(source[i] ?? '')) i += 1;
      tokens.push({ kind: 'word', text: source.slice(start, i) });
    } else if (/\d/.test(c)) {
      while (/[\w.]/.test(source[i] ?? '')) i += 1;
      tokens.push({ kind: 'value', text: '0' });
    } else {
      tokens.push({ kind: 'punct', text: c });
      i += 1;
    }
  }
  return tokens;
}

/** Every module specifier a file imports: `import … from`, `export … from`, `import 'x'`, `import('x')`. */
export function importsOf(source: string): string[] {
  const tokens = tokenize(source);
  const found = new Set<string>();
  tokens.forEach((token, k) => {
    if (token.kind !== 'word') return;
    const next = tokens[k + 1];
    const afterParen = tokens[k + 2];
    if (token.text === 'from' && next?.kind === 'string') found.add(next.text);
    if (token.text === 'import' && next?.kind === 'string') found.add(next.text);
    const opensCall = next?.kind === 'punct' && next.text === '(';
    if (token.text === 'import' && opensCall && afterParen?.kind === 'string') {
      found.add(afterParen.text);
    }
  });
  return [...found];
}

/**
 * Whether code calls `toFixed`, which rounds an exact tie away from zero where every DegenView
 * formatter (Rust's `{:.N}`) rounds it to even. Text in strings and comments does not count.
 */
export function callsToFixed(source: string): boolean {
  const tokens = tokenize(source);
  return tokens.some(
    (token, k) =>
      token.kind === 'word' &&
      token.text === 'toFixed' &&
      tokens[k - 1]?.text === '.' &&
      tokens[k + 1]?.text === '(',
  );
}

/** The one file that may call `toFixed`: `fixed`, which corrects its ties. */
const FIXED_HOME = 'packages/core/src/format/fixed.ts';

/** `@scope/name/sub` → `@scope/name`, `name/sub` → `name`. */
export function packageOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

/** Whether `rule` lets `specifier` (of package `pkg`) in by its subpath list, if it has one. */
function admitsSubpath(rule: Rule, pkg: string, specifier: string): boolean {
  const listed = rule.subpaths?.[pkg];
  if (listed === undefined) return true;
  const subpath = specifier.slice(pkg.length + 1);
  const exact = rule.exactSubpaths?.includes(pkg) === true;
  return listed.some(
    (allowed) => subpath === allowed || (!exact && subpath.startsWith(`${allowed}/`)),
  );
}

export function findViolations(workspaces: readonly Workspace[]): Violation[] {
  const violations: Violation[] = [];
  for (const workspace of workspaces) {
    const rule = RULES[workspace.name];
    if (!rule) {
      violations.push({ workspace: workspace.name, message: 'has no layering rule' });
      continue;
    }
    const prodInternal = new Set(rule.internal);
    const testInternal = new Set([...rule.internal, ...(rule.testInternal ?? []), TESTKIT]);
    const declared = new Set([...workspace.dependencies, ...workspace.devDependencies]);

    for (const dep of workspace.dependencies) {
      if (dep.startsWith('@md/') && !prodInternal.has(dep)) {
        violations.push({ workspace: workspace.name, message: `may not depend on ${dep}` });
      }
    }
    for (const dep of workspace.devDependencies) {
      if (dep.startsWith('@md/') && !testInternal.has(dep)) {
        violations.push({ workspace: workspace.name, message: `may not dev-depend on ${dep}` });
      }
    }

    for (const file of workspace.files) {
      const path = file.path.replaceAll('\\', '/');
      if (!file.isTest && !path.endsWith(FIXED_HOME) && callsToFixed(file.text)) {
        violations.push({
          workspace: workspace.name,
          file: file.path,
          message:
            'calls toFixed, which rounds a tie away from zero: use fixed() from @md/core/format',
        });
      }
      for (const specifier of importsOf(file.text)) {
        const where = { workspace: workspace.name, file: file.path };
        if (specifier.startsWith('.')) {
          const target = resolve(dirname(file.path), specifier);
          const inside = relative(workspace.dir, target);
          if (inside.startsWith('..') || inside.split(sep)[0] === '..') {
            violations.push({ ...where, message: `reaches outside its workspace: ${specifier}` });
          }
          continue;
        }
        if (specifier.startsWith('node:')) {
          if (!rule.node && !file.isTest) {
            violations.push({ ...where, message: `may not import Node built-in ${specifier}` });
          }
          continue;
        }
        const pkg = packageOf(specifier);
        if (pkg.startsWith('@md/')) {
          const allowed = file.isTest ? testInternal : prodInternal;
          if (pkg !== workspace.name && !allowed.has(pkg)) {
            violations.push({ ...where, message: `may not import ${pkg}` });
          } else if (!admitsSubpath(rule, pkg, specifier)) {
            violations.push({ ...where, message: `may not import ${specifier}` });
          }
          continue;
        }
        if (file.isTest && TEST_EXTERNALS.includes(pkg)) continue;
        if (rule.external && !rule.external.includes(pkg) && !file.isTest) {
          violations.push({ ...where, message: `may not import external package ${pkg}` });
          continue;
        }
        if (!declared.has(pkg) && !declared.has(`@types/${pkg}`)) {
          violations.push({ ...where, message: `imports undeclared package ${pkg}` });
        }
      }
    }
  }
  return violations;
}

const SOURCE = /\.(?:ts|tsx|mts|cts)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage']);

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
        out.push(...listSources(join(dir, entry.name)));
      }
    } else if (SOURCE.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const isTestPath = (path: string) =>
  /\.(?:test|spec)\.tsx?$/.test(path) || path.split(sep).includes('test');

/** Reads every workspace listed in pnpm-workspace.yaml's `packages` globs (`dir/*` or `dir`). */
export function loadWorkspaces(root: string): Workspace[] {
  const yaml = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
  const block = yaml.split(/^packages:\s*$/m)[1]?.split(/^\S/m)[0] ?? '';
  const globs = [...block.matchAll(/^\s+-\s+(\S+)\s*$/gm)].map((m) => m[1] ?? '');
  const dirs = globs.flatMap((glob) =>
    glob.endsWith('/*')
      ? readdirSync(join(root, glob.slice(0, -2)), { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => join(root, glob.slice(0, -2), e.name))
      : [join(root, glob)],
  );
  return dirs.map((dir) => {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      name: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return {
      name: pkg.name,
      dir,
      dependencies: Object.keys(pkg.dependencies ?? {}),
      devDependencies: Object.keys(pkg.devDependencies ?? {}),
      files: listSources(dir).map((path) => ({
        path,
        text: readFileSync(path, 'utf8'),
        isTest: isTestPath(relative(dir, path)),
      })),
    };
  });
}
