// Runs the visual regression suite inside the pinned Playwright Docker image so font rendering and
// canvas anti-aliasing match across developer machines and CI (Q-03).
//
// Usage:
//   node e2e/visual/run-docker.ts [--update]
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Pinned Playwright image matching `@playwright/test` 1.65.1 in the workspace lockfile. */
export const PLAYWRIGHT_DOCKER_IMAGE = 'mcr.microsoft.com/playwright:v1.65.1-noble';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

function dockerAvailable(): { readonly ok: boolean; readonly detail: string } {
  const probe = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (probe.error !== undefined) {
    return { ok: false, detail: `Docker CLI is not available: ${probe.error.message}` };
  }
  if (probe.status !== 0) {
    const stderr = (probe.stderr ?? '').trim();
    return {
      ok: false,
      detail: `Docker daemon is not reachable (exit ${probe.status}): ${stderr || 'no output'}`,
    };
  }
  return { ok: true, detail: (probe.stdout ?? '').trim() };
}

function main(): void {
  const update = process.argv.includes('--update');
  const check = dockerAvailable();
  if (!check.ok) {
    process.stderr.write(`${check.detail}\n`);
    process.stderr.write(
      `Visual regression requires Docker to run inside ${PLAYWRIGHT_DOCKER_IMAGE}.\n`,
    );
    process.exit(1);
  }

  const webDist = join(REPO_ROOT, 'apps', 'web', 'dist', 'index.html');
  if (!existsSync(webDist)) {
    process.stderr.write(
      'Built web app not found at apps/web/dist. Run "pnpm --filter @md/web build" first.\n',
    );
    process.exit(1);
  }

  const playwrightCmd = [
    'corepack enable pnpm',
    'pnpm install --frozen-lockfile --offline || pnpm install --frozen-lockfile',
    `pnpm --filter @md/e2e exec playwright test --project=chromium visual/${update ? ' --update-snapshots' : ''}`,
  ].join(' && ');

  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--ipc=host',
      '-e',
      'MD_VISUAL_IN_DOCKER=1',
      '-v',
      `${REPO_ROOT}:/work`,
      '-w',
      '/work',
      PLAYWRIGHT_DOCKER_IMAGE,
      'bash',
      '-lc',
      playwrightCmd,
    ],
    { stdio: 'inherit' },
  );

  process.exit(result.status ?? 1);
}

if (import.meta.main) {
  main();
}
