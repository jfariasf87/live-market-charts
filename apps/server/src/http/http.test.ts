import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import { Problem } from '@md/protocol/errors';
import { defineRoutes } from '@md/protocol/route';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { loadConfig, type ServerConfig } from '../config.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { dataFiles, openDataStore } from '../db/index.ts';
import { createSystemClock, MAX_TIMEOUT_MS, startServer } from '../main.ts';
import { openSecretVault, REDACTED } from '../secrets/index.ts';
import { buildApp } from './app.ts';
import { createLogger } from './logger.ts';
import { PROBLEM_CONTENT_TYPE } from './problem.ts';
import { defineHandler, type RouteModule } from './route.ts';
import { CSP_HEADER, SECURITY_HEADERS } from './security.ts';
import { IMMUTABLE_CACHE_CONTROL, isSafeStaticPath, NO_CACHE_CONTROL } from './static.ts';

const TEST_ROUTES = defineRoutes({
  boom: {
    method: 'GET',
    path: '/test-boom',
    response: z.object({ ok: z.boolean() }),
    auth: false,
  },
  validated: {
    method: 'POST',
    path: '/test-validate/:id',
    params: z.object({ id: z.string().regex(/^\d+$/) }),
    query: z.object({ page: z.string().regex(/^\d+$/).transform(Number) }),
    body: z.object({ count: z.number().int().min(1) }),
    response: z.object({ id: z.string(), page: z.number(), count: z.number() }),
    auth: false,
  },
  wsUpgrade: {
    method: 'GET',
    path: '/test-ws',
    response: z.object({ upgraded: z.boolean() }),
    auth: false,
  },
});

const extraTestModule: RouteModule = () => [
  defineHandler(TEST_ROUTES.boom, () => {
    throw new Error('SECRET_INTERNAL_SQLITE_DETAIL_DO_NOT_LEAK');
  }),
  defineHandler(TEST_ROUTES.validated, ({ params, query, body }) => ({
    id: params.id,
    page: query.page,
    count: body.count,
  })),
  defineHandler(TEST_ROUTES.wsUpgrade, () => ({ upgraded: true })),
];

interface HttpHarness {
  readonly rootDir: string;
  readonly webRoot: string;
  readonly logger: RecordingLogger;
  readonly vault: Extract<ReturnType<typeof openSecretVault>, { ok: true }>['vault'];
  readonly app: Awaited<ReturnType<typeof buildApp>>;
  cleanup(): Promise<void>;
}

const activeHarnesses: HttpHarness[] = [];

async function createHttpHarness(options?: {
  readonly trustProxy?: boolean;
}): Promise<HttpHarness> {
  const rootDir = mkdtempSync(join(tmpdir(), 'md-s02-http-'));
  const dataDir = join(rootDir, 'data');
  const webRoot = join(rootDir, 'web');
  const assetsDir = join(webRoot, 'assets');
  mkdirSync(assetsDir, { recursive: true });

  // Sibling secret outside webRoot that traversal attacks try to read.
  writeFileSync(join(rootDir, 'secret.txt'), 'TOP_SECRET_OUTSIDE_WEB_ROOT', 'utf8');

  // SPA entry point.
  writeFileSync(
    join(webRoot, 'index.html'),
    '<!doctype html><html><body>SPA</body></html>',
    'utf8',
  );

  // Hashed JS asset with precompressed .br and .gz siblings.
  const jsPlain = 'export const answer = 42;\n'.repeat(20);
  writeFileSync(join(assetsDir, 'app-abc123.js'), jsPlain, 'utf8');
  writeFileSync(join(assetsDir, 'app-abc123.js.br'), brotliCompressSync(Buffer.from(jsPlain)));
  writeFileSync(join(assetsDir, 'app-abc123.js.gz'), gzipSync(Buffer.from(jsPlain)));

  // Hashed CSS asset with ONLY .gz sibling (no .br).
  const cssPlain = 'body { color: #111; }\n'.repeat(10);
  writeFileSync(join(assetsDir, 'style-def456.css'), cssPlain, 'utf8');
  writeFileSync(join(assetsDir, 'style-def456.css.gz'), gzipSync(Buffer.from(cssPlain)));

  const clock = new ManualClock(1_700_000_000_000);
  const logger = new RecordingLogger();
  const files = dataFiles(dataDir);
  const opened = openDataStore(files.data, logger);
  if (!opened.ok) {
    throw new Error(`openDataStore failed: ${opened.error.kind}`);
  }
  const vaultOpened = openSecretVault({ dataDir, env: {}, logger });
  if (!vaultOpened.ok) {
    opened.store.close();
    throw new Error(`openSecretVault failed: ${vaultOpened.error.message}`);
  }

  const config: ServerConfig = {
    dataDir,
    host: '127.0.0.1',
    port: 8080,
    trustProxy: options?.trustProxy ?? false,
    webRoot,
    logLevel: 'info',
  };

  const app = await buildApp({
    config,
    clock,
    logger,
    auth: opened.store.auth,
    vault: vaultOpened.vault,
    extraModules: [extraTestModule],
  });

  const harness: HttpHarness = {
    rootDir,
    webRoot,
    logger,
    vault: vaultOpened.vault,
    app,
    async cleanup(): Promise<void> {
      await app.close();
      opened.store.close();
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
  activeHarnesses.push(harness);
  return harness;
}

function expectSecurityHeaders(
  headers: Record<string, string | string[] | number | undefined>,
): void {
  expect(headers['content-security-policy']).toBe(CSP_HEADER);
  expect(headers['x-content-type-options']).toBe(SECURITY_HEADERS['x-content-type-options']);
  expect(headers['referrer-policy']).toBe(SECURITY_HEADERS['referrer-policy']);
  expect(headers['cross-origin-opener-policy']).toBe(
    SECURITY_HEADERS['cross-origin-opener-policy'],
  );
}

afterEach(async () => {
  vi.useRealTimers();
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop();
    if (h !== undefined) await h.cleanup();
  }
});

describe('HTTP server, headers, origin checks, errors, and static files', () => {
  it('serves GET /api/health without auth and sets all security headers', async () => {
    const h = await createHttpHarness();
    const res = await h.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expectSecurityHeaders(res.headers);
  });

  it('enforces same-origin on mutations and WebSocket upgrades', async () => {
    const h = await createHttpHarness();

    // Missing Origin on POST -> 403 origin_mismatch with security headers.
    const missingOrigin = await h.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: { host: '127.0.0.1:8080' },
      payload: { password: 'valid-password-123', confirmation: 'valid-password-123' },
    });
    expect(missingOrigin.statusCode).toBe(403);
    expect(missingOrigin.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
    expect(missingOrigin.json()).toMatchObject({
      type: '/problems/origin_mismatch',
      status: 403,
      code: 'origin_mismatch',
    });
    expectSecurityHeaders(missingOrigin.headers);

    // Foreign host, foreign port, foreign scheme, and null Origin -> 403.
    for (const badOrigin of [
      'http://evil.example:8080',
      'http://127.0.0.1:9090',
      'https://127.0.0.1:8080',
      'null',
      'http://127.0.0.1:8080/extra',
    ]) {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/auth/setup',
        headers: { host: '127.0.0.1:8080', origin: badOrigin },
        payload: { password: 'valid-password-123', confirmation: 'valid-password-123' },
      });
      expect(res.statusCode, badOrigin).toBe(403);
      expect(res.json().code, badOrigin).toBe('origin_mismatch');
    }

    // DELETE without Origin -> 403.
    const badDelete = await h.app.inject({
      method: 'DELETE',
      url: '/api/auth/sessions/some-id',
      headers: { host: '127.0.0.1:8080' },
    });
    expect(badDelete.statusCode).toBe(403);

    // WebSocket upgrade (GET + Upgrade: websocket) requires matching Origin.
    const wsMissing = await h.app.inject({
      method: 'GET',
      url: '/api/test-ws',
      headers: { host: '127.0.0.1:8080', upgrade: 'websocket', connection: 'Upgrade' },
    });
    expect(wsMissing.statusCode).toBe(403);

    const wsForeign = await h.app.inject({
      method: 'GET',
      url: '/api/test-ws',
      headers: {
        host: '127.0.0.1:8080',
        origin: 'http://attacker.invalid',
        upgrade: 'websocket',
        connection: 'Upgrade',
      },
    });
    expect(wsForeign.statusCode).toBe(403);

    const wsValid = await h.app.inject({
      method: 'GET',
      url: '/api/test-ws',
      headers: {
        host: '127.0.0.1:8080',
        origin: 'http://127.0.0.1:8080',
        upgrade: 'websocket',
        connection: 'Upgrade',
      },
    });
    expect(wsValid.statusCode).toBe(200);
    expect(wsValid.json()).toEqual({ upgraded: true });

    // Trusted proxy honors X-Forwarded-Proto and X-Forwarded-Host.
    const proxied = await createHttpHarness({ trustProxy: true });
    const proxiedOk = await proxied.app.inject({
      method: 'GET',
      url: '/api/test-ws',
      headers: {
        host: '127.0.0.1:8080',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'market.tailnet.ts.net',
        origin: 'https://market.tailnet.ts.net',
        upgrade: 'websocket',
      },
    });
    expect(proxiedOk.statusCode).toBe(200);
  });

  it('validates params/query/body via zod and hides internal error details', async () => {
    const h = await createHttpHarness();

    // Validated request passes with coerced query integer.
    const valid = await h.app.inject({
      method: 'POST',
      url: '/api/test-validate/42?page=3',
      headers: { host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' },
      payload: { count: 5 },
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toEqual({ id: '42', page: 3, count: 5 });

    // Invalid body returns RFC 9457 invalid_request with issues.
    const invalidBody = await h.app.inject({
      method: 'POST',
      url: '/api/test-validate/42?page=3',
      headers: { host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' },
      payload: { count: 0 },
    });
    expect(invalidBody.statusCode).toBe(400);
    expect(invalidBody.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
    const bodyProblem = Problem.parse(invalidBody.json());
    expect(bodyProblem.code).toBe('invalid_request');
    expect(bodyProblem.issues?.[0]?.in).toBe('body');
    expect(bodyProblem.issues?.[0]?.path).toEqual(['count']);
    expectSecurityHeaders(invalidBody.headers);

    // Invalid query parameter reports `in: 'query'`.
    const invalidQuery = await h.app.inject({
      method: 'POST',
      url: '/api/test-validate/42?page=abc',
      headers: { host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' },
      payload: { count: 1 },
    });
    expect(invalidQuery.statusCode).toBe(400);
    const queryProblem = Problem.parse(invalidQuery.json());
    expect(queryProblem.issues?.[0]?.in).toBe('query');

    // Unknown /api route returns 404 not_found Problem JSON.
    const missingApi = await h.app.inject({ method: 'GET', url: '/api/does-not-exist' });
    expect(missingApi.statusCode).toBe(404);
    expect(missingApi.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
    expect(Problem.parse(missingApi.json()).code).toBe('not_found');
    expectSecurityHeaders(missingApi.headers);

    // Internal error returns 500 internal_error with only a request id (no message or stack).
    const boom = await h.app.inject({ method: 'GET', url: '/api/test-boom' });
    expect(boom.statusCode).toBe(500);
    expect(boom.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
    const boomProblem = Problem.parse(boom.json());
    expect(boomProblem.code).toBe('internal_error');
    expect(boomProblem.detail).toMatch(/^Request id: /);
    expect(boom.body).not.toContain('SECRET_INTERNAL_SQLITE_DETAIL_DO_NOT_LEAK');
    expect(boom.body).not.toContain('at ');
    expectSecurityHeaders(boom.headers);
  });

  it('serves static assets with immutable caching, precompressed .br/.gz, SPA fallback, and refuses traversal', async () => {
    const h = await createHttpHarness();

    // 1. Hashed asset with Accept-Encoding: br -> serves .br with immutable cache.
    const brRes = await h.app.inject({
      method: 'GET',
      url: '/assets/app-abc123.js',
      headers: { 'accept-encoding': 'br' },
    });
    expect(brRes.statusCode).toBe(200);
    expect(brRes.headers['cache-control']).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(brRes.headers['content-encoding']).toBe('br');
    expect(String(brRes.headers.vary).toLowerCase()).toContain('accept-encoding');
    expect(String(brRes.headers['content-type'])).toContain('javascript');
    expectSecurityHeaders(brRes.headers);

    // 2. Hashed asset with Accept-Encoding: gzip -> serves .gz.
    const gzRes = await h.app.inject({
      method: 'GET',
      url: '/assets/app-abc123.js',
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(gzRes.statusCode).toBe(200);
    expect(gzRes.headers['cache-control']).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(gzRes.headers['content-encoding']).toBe('gzip');
    expect(brotliDecompressSync(brRes.rawPayload)).toEqual(gunzipSync(gzRes.rawPayload));

    // 3. Asset with only .gz falls back from br to gz when client accepts both.
    const fallbackGz = await h.app.inject({
      method: 'GET',
      url: '/assets/style-def456.css',
      headers: { 'accept-encoding': 'br, gzip' },
    });
    expect(fallbackGz.statusCode).toBe(200);
    expect(fallbackGz.headers['cache-control']).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(fallbackGz.headers['content-encoding']).toBe('gzip');

    // 4. Asset without Accept-Encoding serves uncompressed.
    const rawRes = await h.app.inject({
      method: 'GET',
      url: '/assets/app-abc123.js',
    });
    expect(rawRes.statusCode).toBe(200);
    expect(rawRes.headers['content-encoding']).toBeUndefined();
    expect(rawRes.rawPayload).toEqual(brotliDecompressSync(brRes.rawPayload));

    // 5. Non-/api SPA routes fall back to index.html with no-cache and security headers.
    const spaRes = await h.app.inject({ method: 'GET', url: '/charts/BTCUSDT' });
    expect(spaRes.statusCode).toBe(200);
    expect(spaRes.headers['cache-control']).toBe(NO_CACHE_CONTROL);
    expect(String(spaRes.headers['content-type'])).toContain('text/html');
    expect(spaRes.body).toContain('SPA');
    expectSecurityHeaders(spaRes.headers);

    // 6. Encoded and backslash traversal forms preserved by light-my-request are refused via inject().
    for (const attack of [
      '/%2e%2e%2fsecret.txt',
      '/..%2fsecret.txt',
      '/%252e%252e/secret.txt',
      '/%5c..%5csecret.txt',
    ]) {
      const res = await h.app.inject({ method: 'GET', url: attack });
      expect(res.statusCode, attack).toBe(400);
      expect(res.body, attack).not.toContain('TOP_SECRET_OUTSIDE_WEB_ROOT');
      expect(res.body, attack).not.toContain('SPA');
      expectSecurityHeaders(res.headers);
    }

    // light-my-request applies WHATWG URL normalization to `/../` and `/%2e%2e/` before Fastify
    // receives the request. Verify inject() still never leaks the sibling file, and verify every
    // raw and encoded traversal form returns 400 over a real HTTP request where req.url is raw.
    for (const normalizedByClient of [
      '/../secret.txt',
      '/assets/../../secret.txt',
      '/%2e%2e/secret.txt',
    ]) {
      expect(isSafeStaticPath(normalizedByClient), normalizedByClient).toBe(false);
      const res = await h.app.inject({ method: 'GET', url: normalizedByClient });
      expect(res.body, normalizedByClient).not.toContain('TOP_SECRET_OUTSIDE_WEB_ROOT');
    }

    const address = await h.app.listen({ host: '127.0.0.1', port: 0 });
    const port = Number(new URL(address).port);
    for (const rawAttack of [
      '/../secret.txt',
      '/assets/../../secret.txt',
      '/%2e%2e/secret.txt',
      '/assets/%2e%2e/%2e%2e/secret.txt',
      '/%2e%2e%2fsecret.txt',
      '/..%2fsecret.txt',
      '/%252e%252e/secret.txt',
      '/..\\secret.txt',
      '/%5c..%5csecret.txt',
    ]) {
      const rawRes = await new Promise<{
        readonly statusCode: number;
        readonly headers: Record<string, string | string[] | undefined>;
        readonly body: string;
      }>((resolveReq, rejectReq) => {
        const req = httpRequest(
          { host: '127.0.0.1', port, method: 'GET', path: rawAttack },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () =>
              resolveReq({
                statusCode: res.statusCode ?? 0,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.on('error', rejectReq);
        req.end();
      });
      expect(rawRes.statusCode, rawAttack).toBe(400);
      expect(rawRes.body, rawAttack).not.toContain('TOP_SECRET_OUTSIDE_WEB_ROOT');
      expect(rawRes.body, rawAttack).not.toContain('SPA');
      expectSecurityHeaders(rawRes.headers);
    }
  });
});

describe('pino logger redaction and vault redactor integration', () => {
  it('redacts sensitive fields and scrubs vault secrets from serialized log lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-s02-log-'));
    try {
      const opened = openSecretVault({ dataDir: dir, env: {} });
      if (!opened.ok) throw new Error(opened.error.message);
      const apiSecret = 'sk_live_very_secret_provider_key_42';
      opened.vault.seal(apiSecret);

      const lines: string[] = [];
      const logger = createLogger({
        level: 'info',
        getRedactor: () => opened.vault.redactor(),
        destination: { write: (chunk: string) => lines.push(chunk) },
      });

      logger.info(
        {
          authorization: 'Bearer raw-bearer-token',
          cookie: 'md_session=raw-cookie-token',
          password: 'plain-password-value',
          secret: 'inline-secret-value',
          nested: {
            token: 'nested-token-value',
            note: `url=https://example.test?key=${apiSecret}`,
          },
        },
        `Leaked in message: ${apiSecret}`,
      );

      expect(lines).toHaveLength(1);
      const output = lines[0] ?? '';
      expect(output).not.toContain('raw-bearer-token');
      expect(output).not.toContain('raw-cookie-token');
      expect(output).not.toContain('plain-password-value');
      expect(output).not.toContain('inline-secret-value');
      expect(output).not.toContain('nested-token-value');
      expect(output).not.toContain(apiSecret);
      expect(output).toContain(REDACTED);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('config, system clock, and server boot', () => {
  it('loads defaults and validates overrides with zod', () => {
    const cwd = resolve(tmpdir());
    const defaults = loadConfig({}, cwd);
    expect(defaults.ok).toBe(true);
    if (defaults.ok) {
      expect(defaults.config.dataDir).toBe(join(homedir(), 'md-data'));
      expect(defaults.config.host).toBe('127.0.0.1');
      expect(defaults.config.port).toBe(8080);
      expect(defaults.config.trustProxy).toBe(false);
      expect(defaults.config.webRoot).toBe(resolve(cwd, '../web/dist'));
    }

    const custom = loadConfig(
      {
        MD_DATA_DIR: '/srv/data',
        MD_HOST: '0.0.0.0',
        MD_PORT: '9090',
        MD_TRUST_PROXY: 'true',
        MD_WEB_ROOT: '/srv/web',
        MD_LOG_LEVEL: 'debug',
      },
      cwd,
    );
    expect(custom.ok).toBe(true);
    if (custom.ok) {
      expect(custom.config.host).toBe('0.0.0.0');
      expect(custom.config.port).toBe(9090);
      expect(custom.config.trustProxy).toBe(true);
      expect(custom.config.logLevel).toBe('debug');
    }

    const badPort = loadConfig({ MD_PORT: '99999' }, cwd);
    expect(badPort.ok).toBe(false);
    if (!badPort.ok) {
      expect(badPort.error.kind).toBe('invalid_config');
      expect(badPort.error.issues[0]?.field).toBe('MD_PORT');
    }

    const badProxy = loadConfig({ MD_TRUST_PROXY: 'maybe' }, cwd);
    expect(badProxy.ok).toBe(false);
  });

  it('chunks delays longer than 2^31 - 1 ms and supports cancel, every, and sleep abort', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const clock = createSystemClock();

    expect(clock.now()).toBe(1_000);

    // Delay larger than 2^31 - 1 ms (30 days).
    const thirtyDays = 30 * 24 * 60 * 60 * 1000;
    expect(thirtyDays).toBeGreaterThan(MAX_TIMEOUT_MS);
    let firedAt: number | undefined;
    clock.after(thirtyDays, () => {
      firedAt = clock.now();
    });

    await vi.advanceTimersByTimeAsync(MAX_TIMEOUT_MS);
    expect(firedAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(thirtyDays - MAX_TIMEOUT_MS);
    expect(firedAt).toBe(1_000 + thirtyDays);

    // Repeating interval and cancel.
    const ticks: number[] = [];
    const timer = clock.every(100, () => {
      ticks.push(clock.now());
      if (ticks.length === 2) timer.cancel();
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(ticks).toHaveLength(2);

    // Sleep resolves and aborts cleanly.
    const controller = new AbortController();
    const sleeping = clock.sleep(5_000, controller.signal);
    controller.abort(new Error('cancelled'));
    await expect(sleeping).rejects.toThrow('cancelled');
  });

  it('boots store, backups, vault, HTTP listener and shuts down cleanly, or logs fatal on bad config', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-s02-boot-'));
    const logger = new RecordingLogger();
    try {
      let exitCode: number | undefined;
      const bad = await startServer({
        env: { MD_PORT: 'not-a-port' },
        logger,
        installSignalHandlers: false,
        onFatal: (code) => {
          exitCode = code;
        },
      });
      expect(bad).toBeUndefined();
      expect(exitCode).toBe(1);
      expect(logger.entries.some((e) => e.level === 'fatal')).toBe(true);

      const clock = new ManualClock(1_700_000_000_000);
      const running = await startServer({
        env: {
          MD_DATA_DIR: join(dir, 'data'),
          MD_HOST: '127.0.0.1',
          MD_PORT: '0',
          MD_WEB_ROOT: join(dir, 'web'),
        },
        clock,
        logger,
        installSignalHandlers: false,
      });
      expect(running).toBeDefined();
      if (running !== undefined) {
        const health = await running.app.inject({ method: 'GET', url: '/api/health' });
        expect(health.statusCode).toBe(200);
        expect(health.json()).toEqual({ ok: true });
        await running.stop();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
