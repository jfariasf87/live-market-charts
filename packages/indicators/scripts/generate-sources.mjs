// Generates TypeScript string modules in `src/bundled/sources/` from `pine/*.pine` so bundled
// indicator sources load identically in the browser and Node without runtime file I/O.
// Usage:
//   node packages/indicators/scripts/generate-sources.mjs          # write generated modules
//   node packages/indicators/scripts/generate-sources.mjs --check  # verify files match
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PINE_DIR = join(PACKAGE_ROOT, 'pine');
const OUT_DIR = join(PACKAGE_ROOT, 'src', 'bundled', 'sources');

function normalizeLf(text) {
  return text.replaceAll('\r\n', '\n');
}

function escapeTemplateLiteral(text) {
  return text.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${');
}

function identifierFor(id) {
  return id.replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase());
}

function renderSourceModule(id, source) {
  const escaped = escapeTemplateLiteral(source);
  return [
    `// Generated from packages/indicators/pine/${id}.pine. Do not edit by hand.`,
    `export const SOURCE = \`${escaped}\`;`,
    '',
  ].join('\n');
}

function renderIndexModule(ids) {
  const imports = ids.map((id) => `import { SOURCE as ${identifierFor(id)} } from './${id}.ts';`);
  const entries = ids.map((id) => {
    const ident = identifierFor(id);
    const key = id.includes('-') ? `'${id}'` : id;
    return key === ident ? `  ${ident},` : `  ${key}: ${ident},`;
  });
  return [
    '// Generated from packages/indicators/pine/*.pine. Do not edit by hand.',
    ...imports,
    '',
    '/** Bundled Pine script sources keyed by stable indicator id. */',
    'export const BUNDLED_SOURCES = {',
    ...entries,
    '} as const;',
    '',
    'export type BundledSourceId = keyof typeof BUNDLED_SOURCES;',
    '',
  ].join('\n');
}

const checkOnly = process.argv.includes('--check');
const ids = readdirSync(PINE_DIR)
  .filter((name) => name.endsWith('.pine'))
  .map((name) => name.slice(0, -'.pine'.length))
  .sort();
const expected = new Map();
for (const id of ids) {
  const raw = readFileSync(join(PINE_DIR, `${id}.pine`), 'utf8');
  expected.set(`${id}.ts`, renderSourceModule(id, normalizeLf(raw)));
}
expected.set('index.ts', renderIndexModule(ids));

if (checkOnly) {
  const problems = [];
  const actualNames = new Set(readdirSync(OUT_DIR).filter((name) => name.endsWith('.ts')));
  for (const [name, content] of expected) {
    if (!actualNames.has(name)) {
      problems.push(`missing generated file: src/bundled/sources/${name}`);
      continue;
    }
    const disk = normalizeLf(readFileSync(join(OUT_DIR, name), 'utf8'));
    if (disk !== content) {
      problems.push(`out-of-date generated file: src/bundled/sources/${name}`);
    }
    actualNames.delete(name);
  }
  for (const extra of actualNames) {
    problems.push(`unexpected generated file: src/bundled/sources/${extra}`);
  }
  if (problems.length > 0) {
    process.stderr.write(`${problems.join('\n')}\n`);
    process.exit(1);
  }
} else {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const existing of readdirSync(OUT_DIR)) {
    if (existing.endsWith('.ts') && !expected.has(existing)) {
      unlinkSync(join(OUT_DIR, existing));
    }
  }
  for (const [name, content] of expected) {
    writeFileSync(join(OUT_DIR, name), content, 'utf8');
  }
}
