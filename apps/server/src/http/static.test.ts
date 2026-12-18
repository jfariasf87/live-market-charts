// The Pine worker's own content security policy: its built chunk is served with the policy that
// allows eval and forbids every connection, however it is asked for, while every other file and
// the page keep the page's policy.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../config.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { type DataStore, dataFiles, openDataStore } from '../db/index.ts';
import { buildApp } from './app.ts';
import { CSP_HEADER, SECURITY_HEADERS } from './security.ts';
import { IMMUTABLE_CACHE_CONTROL, PINE_WORKER_CSP } from './static.ts';

/** A worker chunk name as Vite builds it: the entry's name, a dash and an 8-character hash. */
const WORKER_CHUNK = 'pine.worker-B4_x-9Qz.js';
const WORKER_SOURCE = 'self.onmessage = () => {};\n'.repeat(40);

let rootDir: string;
let store: DataStore;
let app: FastifyInstance;

beforeAll(async () => {
  rootDir = mkdtempSync(join(tmpdir(), 'md-static-csp-'));
  const webRoot = join(rootDir, 'web');
  const assets = join(webRoot, 'assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html><html><body>SPA</body></html>');
  writeFileSync(join(assets, WORKER_CHUNK), WORKER_SOURCE);
  writeFileSync(join(assets, `${WORKER_CHUNK}.br`), brotliCompressSync(Buffer.from(WORKER_SOURCE)));
  writeFileSync(join(assets, `${WORKER_CHUNK}.gz`), gzipSync(WORKER_SOURCE));
  writeFileSync(join(assets, `${WORKER_CHUNK}.map`), '{"version":3}');
  writeFileSync(join(assets, 'index-C2a9f0Lk.js'), 'export {};\n');
  writeFileSync(join(assets, 'pine.worker.js'), 'export {};\n');
  writeFileSync(join(assets, 'xpine.worker-B4_x-9Qz.js'), 'export {};\n');
  writeFileSync(join(webRoot, WORKER_CHUNK), 'export {};\n');
  mkdirSync(join(webRoot, 'nested/assets'), { recursive: true });
  writeFileSync(join(webRoot, 'nested/assets', WORKER_CHUNK), 'export {};\n');

  const logger = new RecordingLogger();
  const opened = openDataStore(dataFiles(join(rootDir, 'data')).data, logger);
  if (!opened.ok) throw new Error(`openDataStore failed: ${opened.error.kind}`);
  store = opened.store;
  const config: ServerConfig = {
    dataDir: join(rootDir, 'data'),
    host: '127.0.0.1',
    port: 8080,
    trustProxy: false,
    webRoot,
    logLevel: 'info',
  };
  app = await buildApp({
    config,
    clock: new ManualClock(1_700_000_000_000),
    logger,
    auth: store.auth,
  });
});

afterAll(async () => {
  await app.close();
  store.close();
  rmSync(rootDir, { recursive: true, force: true });
});

describe('the Pine worker’s policy', () => {
  it('serves the built worker chunk with its own policy, compressed or not, and its other headers', async () => {
    const plain = await app.inject({ method: 'GET', url: `/assets/${WORKER_CHUNK}` });
    expect(plain.statusCode).toBe(200);
    expect(plain.body).toBe(WORKER_SOURCE);
    expect(plain.headers['content-security-policy']).toBe(PINE_WORKER_CSP);
    expect(PINE_WORKER_CSP).toBe(
      "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'",
    );
    expect(String(plain.headers['content-type'])).toContain('javascript');
    expect(plain.headers['cache-control']).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(plain.headers['x-content-type-options']).toBe(
      SECURITY_HEADERS['x-content-type-options'],
    );
    expect(plain.headers['cross-origin-opener-policy']).toBe(
      SECURITY_HEADERS['cross-origin-opener-policy'],
    );

    for (const [encoding, decompress] of [
      ['br', brotliDecompressSync],
      ['gzip', gunzipSync],
    ] as const) {
      const compressed = await app.inject({
        method: 'GET',
        url: `/assets/${WORKER_CHUNK}`,
        headers: { 'accept-encoding': encoding },
      });
      expect(compressed.statusCode).toBe(200);
      expect(compressed.headers['content-encoding']).toBe(encoding);
      expect(compressed.headers['content-security-policy']).toBe(PINE_WORKER_CSP);
      expect(decompress(compressed.rawPayload).toString()).toBe(WORKER_SOURCE);
    }

    const head = await app.inject({ method: 'HEAD', url: `/assets/${WORKER_CHUNK}` });
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-security-policy']).toBe(PINE_WORKER_CSP);
  });

  it('keeps the worker’s policy on a revalidation, which updates the cached response’s headers', async () => {
    const first = await app.inject({ method: 'GET', url: `/assets/${WORKER_CHUNK}` });
    const etag = first.headers.etag;
    expect(etag).toBeTypeOf('string');
    const revalidated = await app.inject({
      method: 'GET',
      url: `/assets/${WORKER_CHUNK}`,
      headers: { 'if-none-match': String(etag) },
    });
    expect(revalidated.statusCode).toBe(304);
    expect(revalidated.headers['content-security-policy']).toBe(PINE_WORKER_CSP);
  });

  it('leaves the page’s policy on the page, the fallback and every other file', async () => {
    const others = [
      '/',
      '/index.html',
      '/charts/btc',
      '/assets/index-C2a9f0Lk.js',
      `/assets/${WORKER_CHUNK}.map`,
      '/assets/pine.worker.js',
      '/assets/xpine.worker-B4_x-9Qz.js',
      `/${WORKER_CHUNK}`,
      `/nested/assets/${WORKER_CHUNK}`,
      '/assets/missing.js',
      '/api/health',
    ];
    for (const url of others) {
      const response = await app.inject({ method: 'GET', url });
      expect({ url, csp: response.headers['content-security-policy'] }).toEqual({
        url,
        csp: CSP_HEADER,
      });
    }
    // The page may not eval, nor compile WebAssembly: only the worker runs scripts.
    expect(CSP_HEADER).toContain("script-src 'self';");
    expect(CSP_HEADER).not.toContain('eval');
  });
});
