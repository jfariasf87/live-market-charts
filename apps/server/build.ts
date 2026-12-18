// Bundles the server (`src/main.ts` -> `dist/server.mjs`), the Pine alert child entry
// (`packages/pine-bridge/src/node/child.ts` -> `dist/pine-child.mjs`) and the password reset
// (`src/reset-password.ts` -> `dist/reset-password.mjs`) with esbuild so the Docker runtime image
// carries only the three self-contained ESM files and the built web assets.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { type BuildOptions, build, type ImportKind, type Plugin } from 'esbuild';

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SERVER_DIR, '../..');
const DIST_DIR = resolve(SERVER_DIR, 'dist');

const SERVER_ENTRY = resolve(SERVER_DIR, 'src/main.ts');
const RESET_ENTRY = resolve(SERVER_DIR, 'src/reset-password.ts');
const PINE_CHILD_ENTRY = resolve(REPO_ROOT, 'packages/pine-bridge/src/node/child.ts');

// CommonJS dependencies bundled into ESM (`fastify`, `pino`, `ws`, `web-push`, `pinets`) call
// `require(...)` for Node built-ins; provide `createRequire` so those calls resolve at runtime.
const ESM_REQUIRE_BANNER =
  "import { createRequire as __mdCreateRequire } from 'node:module';\n" +
  'const require = __mdCreateRequire(import.meta.url);\n';

// Optional native addons tried inside `ws`'s try/catch; intentionally absent in the pure-JS image.
const EXTERNAL_PACKAGES = new Set(['bufferutil', 'utf-8-validate']);

function resolveEsm(specifier: string, importer: string): string | undefined {
  try {
    const resolved = import.meta.resolve(specifier, pathToFileURL(importer).href);
    return resolved.startsWith('file:') ? fileURLToPath(resolved) : undefined;
  } catch {
    return undefined;
  }
}

function resolveCjs(specifier: string, importer: string): string | undefined {
  try {
    return createRequire(importer).resolve(specifier);
  } catch {
    return undefined;
  }
}

function resolvePackage(specifier: string, importer: string, kind: ImportKind): string | undefined {
  if (kind === 'require-call' || kind === 'require-resolve') {
    return resolveCjs(specifier, importer) ?? resolveEsm(specifier, importer);
  }
  return resolveEsm(specifier, importer) ?? resolveCjs(specifier, importer);
}

/**
 * Resolves bare package specifiers through Node's module resolver and canonicalizes symlinks and
 * pnpm junctions with `realpathSync`. This matches Node 24's exact `exports` resolution and works
 * inside restricted Windows sandboxes where esbuild cannot `ReadDir` NTFS directory junctions.
 */
function nodeResolvePlugin(): Plugin {
  return {
    name: 'node-resolve-realpath',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^[^./\\]/ }, (args) => {
        if (args.kind === 'entry-point') return null;
        if (args.path.startsWith('node:') || isBuiltin(args.path)) {
          return { path: args.path, external: true };
        }
        if (EXTERNAL_PACKAGES.has(args.path)) {
          return { path: args.path, external: true };
        }
        const importer = args.importer.length > 0 ? args.importer : SERVER_ENTRY;
        const resolved = resolvePackage(args.path, importer, args.kind);
        if (resolved === undefined) return null;
        return { path: realpathSync(resolved) };
      });
    },
  };
}

const SHARED_OPTIONS: BuildOptions = {
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  keepNames: true,
  legalComments: 'none',
  external: ['node:*', ...EXTERNAL_PACKAGES],
  banner: { js: ESM_REQUIRE_BANNER },
  plugins: [nodeResolvePlugin()],
  logLevel: 'warning',
};

function formatKiB(bytes: number): string {
  const tenths = Math.round((bytes * 10) / 1024);
  return `${Math.floor(tenths / 10)}.${tenths % 10} KiB`;
}

export async function bundleServer(outDir: string = DIST_DIR): Promise<{
  readonly serverOut: string;
  readonly childOut: string;
  readonly resetOut: string;
}> {
  const serverOut = resolve(outDir, 'server.mjs');
  const childOut = resolve(outDir, 'pine-child.mjs');
  const resetOut = resolve(outDir, 'reset-password.mjs');

  for (const file of [serverOut, childOut, resetOut]) rmSync(file, { force: true });

  await Promise.all([
    build({
      ...SHARED_OPTIONS,
      entryPoints: [SERVER_ENTRY],
      outfile: serverOut,
    }),
    build({
      ...SHARED_OPTIONS,
      entryPoints: [PINE_CHILD_ENTRY],
      outfile: childOut,
    }),
    build({
      ...SHARED_OPTIONS,
      entryPoints: [RESET_ENTRY],
      outfile: resetOut,
    }),
  ]);

  return { serverOut, childOut, resetOut };
}

/**
 * Smoke-tests the bundled `server.mjs` and `pine-child.mjs` in a temporary directory: boots in
 * fixture mode, checks `GET /api/health`, completes first-run setup, and creates a Pine alert so
 * the bundled server forks `pine-child.mjs` under `--permission` and runs the script in it. Then
 * `reset-password.mjs` removes the password while the server runs, which asks for a new one.
 */
async function verifyBundle(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'md-bundle-verify-'));
  const bundleDir = join(root, 'app');
  const dataDir = join(root, 'data');
  const webDir = join(root, 'web');

  let child: ReturnType<typeof spawn> | undefined;
  try {
    const { serverOut, childOut, resetOut } = await bundleServer(bundleDir);
    const serverSize = statSync(serverOut).size;
    const childSize = statSync(childOut).size;
    process.stdout.write(
      `Verified bundle build:\n  ${serverOut} (${formatKiB(serverSize)})\n  ${childOut} (${formatKiB(childSize)})\n`,
    );

    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', serverOut], {
      cwd: bundleDir,
      env: {
        ...process.env,
        MD_DATA_DIR: dataDir,
        MD_WEB_ROOT: webDir,
        MD_HOST: '127.0.0.1',
        MD_PORT: '0',
        MD_MARKET_FIXTURE: '1',
        MD_LOG_LEVEL: 'info',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stderrChunks: string[] = [];
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk.toString('utf8')));

    const baseUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
      let buffer = '';
      const timer = setTimeout(() => {
        rejectUrl(
          new Error(`Timed out waiting for bundled server to listen.\n${stderrChunks.join('')}`),
        );
      }, 15_000);

      child?.once('exit', (code, signal) => {
        clearTimeout(timer);
        rejectUrl(
          new Error(
            `Bundled server exited early (code=${code}, signal=${signal}).\n${stderrChunks.join('')}`,
          ),
        );
      });

      child?.stdout?.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        let newline = buffer.indexOf('\n');
        while (newline !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line.startsWith('{')) {
            try {
              const parsed = JSON.parse(line) as {
                readonly msg?: unknown;
                readonly address?: unknown;
              };
              if (parsed.msg === 'Server listening' && typeof parsed.address === 'string') {
                clearTimeout(timer);
                resolveUrl(parsed.address);
                return;
              }
            } catch {
              // Ignore non-JSON lines.
            }
          }
          newline = buffer.indexOf('\n');
        }
      });
    });

    const health = await fetch(`${baseUrl}/api/health`);
    if (!health.ok) throw new Error(`/api/health returned HTTP ${health.status}`);
    const healthJson = (await health.json()) as { readonly ok?: unknown };
    if (healthJson.ok !== true) throw new Error(`/api/health body was not { ok: true }`);

    const setup = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: {
        origin: baseUrl,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        password: 'bundle-verify-password-1',
        confirmation: 'bundle-verify-password-1',
      }),
    });
    if (!setup.ok)
      throw new Error(`/api/auth/setup returned HTTP ${setup.status}: ${await setup.text()}`);
    const setCookie = setup.headers.get('set-cookie');
    const cookiePair = setCookie?.split(';')[0];
    if (cookiePair === undefined || !cookiePair.startsWith('md_session=')) {
      throw new Error('Setup response did not set md_session cookie');
    }

    const createAlert = await fetch(`${baseUrl}/api/alerts/pine`, {
      method: 'POST',
      headers: {
        origin: baseUrl,
        cookie: cookiePair,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        scriptName: 'Bundle Check',
        source:
          '//@version=6\nindicator("Bundle Check")\nalert("bundle ok", alert.freq_all)\nplot(close)',
        inputs: {},
        market: { source: 'binance', symbol: 'BTCUSDT' },
        timeframe: '1h',
        delivery: { push: false, webhookIds: [] },
      }),
    });
    if (!createAlert.ok) {
      throw new Error(
        `/api/alerts/pine returned HTTP ${createAlert.status}: ${await createAlert.text()}`,
      );
    }
    const created = (await createAlert.json()) as { readonly id: string; readonly state: string };
    if (created.state !== 'active') {
      throw new Error(`Expected active Pine alert, got state=${created.state}`);
    }

    // Give the runner a moment to load fixture history and execute the alert in `pine-child.mjs`.
    await new Promise((done) => setTimeout(done, 1_500));
    const afterRun = await fetch(`${baseUrl}/api/alerts/pine/${created.id}`, {
      headers: { cookie: cookiePair },
    });
    if (!afterRun.ok) throw new Error(`GET alert returned HTTP ${afterRun.status}`);
    const alertState = (await afterRun.json()) as {
      readonly state: string;
      readonly error?: { readonly message: string };
    };
    if (alertState.state !== 'active') {
      throw new Error(
        `Pine alert did not remain active after running in child: state=${alertState.state}, error=${alertState.error?.message ?? 'none'}`,
      );
    }

    const reset = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', resetOut], {
      cwd: bundleDir,
      env: { ...process.env, MD_DATA_DIR: dataDir },
      encoding: 'utf8',
    });
    if (reset.status !== 0 || !reset.stdout.includes('The password is removed.')) {
      throw new Error(`The password reset failed (${reset.status}): ${reset.stderr}`);
    }
    const status = (await (await fetch(`${baseUrl}/api/auth/setup`)).json()) as {
      readonly needsSetup?: unknown;
    };
    if (status.needsSetup !== true) throw new Error('The server still has the removed password');

    const stderr = stderrChunks.join('');
    if (stderr.includes('ERR_ACCESS_DENIED') || stderr.includes('Cannot find module')) {
      throw new Error(`Unexpected stderr from bundled server/child:\n${stderr}`);
    }

    process.stdout.write(
      `Verified bundle runtime at ${baseUrl}: /api/health ok, Pine alert ${created.id} compiled and ran in bundled pine-child.mjs, password reset by bundled reset-password.mjs.\n`,
    );
  } finally {
    if (child !== undefined && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((done) => {
        const force = setTimeout(() => {
          child?.kill('SIGKILL');
          done();
        }, 5_000);
        child?.once('exit', () => {
          clearTimeout(force);
          done();
        });
        child?.kill('SIGTERM');
      });
    }
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (process.argv.includes('--verify')) {
    await verifyBundle();
  } else {
    const { serverOut, childOut } = await bundleServer();
    const serverSize = statSync(serverOut).size;
    const childSize = statSync(childOut).size;
    process.stdout.write(
      `Bundled server:\n  ${serverOut} (${formatKiB(serverSize)})\n  ${childOut} (${formatKiB(childSize)})\n`,
    );
  }
}
