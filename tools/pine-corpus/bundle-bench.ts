// Bundles `packages/chart/bench/browser-entry.ts` for Playwright's Chromium performance harness.
// Resolves workspace `@md/*` subpaths directly to source files so bundling never depends on
// Windows directory junctions under `node_modules/@md/*`.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { build, type Plugin } from 'esbuild';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const ENTRY = join(REPO_ROOT, 'packages', 'chart', 'bench', 'browser-entry.ts');
const protocolRequire = createRequire(join(REPO_ROOT, 'packages', 'protocol', 'package.json'));

const workspacePlugin: Plugin = {
  name: 'md-workspace-subpaths',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^@md\/[^/]+\/.+/ }, (args) => {
      const parts = args.path.split('/');
      const pkg = parts[1];
      const subpath = parts.slice(2).join('/');
      if (pkg === undefined) return null;
      const candidate = join(REPO_ROOT, 'packages', pkg, 'src', subpath, 'index.ts');
      if (existsSync(candidate)) {
        return { path: candidate };
      }
      return null;
    });
    buildApi.onResolve({ filter: /^zod$/ }, () => ({
      path: protocolRequire.resolve('zod'),
    }));
  },
};

async function main(): Promise<void> {
  const outFile = process.argv[2];
  if (outFile === undefined || outFile.trim() === '') {
    process.stderr.write('usage: node tools/pine-corpus/bundle-bench.ts <outfile>\n');
    process.exit(2);
  }
  await build({
    entryPoints: [ENTRY],
    bundle: true,
    format: 'iife',
    target: 'es2023',
    outfile: outFile,
    plugins: [workspacePlugin],
    logLevel: 'silent',
  });
}

if (import.meta.main) {
  await main();
}
