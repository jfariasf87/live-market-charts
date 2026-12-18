import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_COOKIE } from '@md/protocol/auth';
import { Problem } from '@md/protocol/errors';
import { SettingsDocument } from '@md/protocol/settings';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../config.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { dataFiles, openDataStore } from '../db/index.ts';
import { buildApp } from '../http/app.ts';
import { PROBLEM_CONTENT_TYPE } from '../http/problem.ts';

const ORIGIN_HEADERS = {
  host: '127.0.0.1:8080',
  origin: 'http://127.0.0.1:8080',
} as const;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) await fn();
  }
});

async function createSettingsHarness(options?: { readonly omitRepo?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'md-s04-settings-'));
  const clock = new ManualClock(1_700_000_000_000);
  const logger = new RecordingLogger();
  const opened = openDataStore(dataFiles(dir).data, logger);
  if (!opened.ok) throw new Error(`openDataStore failed: ${opened.error.kind}`);

  const config: ServerConfig = {
    dataDir: dir,
    host: '127.0.0.1',
    port: 8080,
    trustProxy: false,
    webRoot: join(dir, 'web'),
    logLevel: 'info',
  };

  const app = await buildApp({
    config,
    clock,
    logger,
    auth: opened.store.auth,
    ...(options?.omitRepo ? {} : { settings: opened.store.settings }),
  });

  cleanups.push(async () => {
    await app.close();
    opened.store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: ORIGIN_HEADERS,
    payload: { password: 'settings-test-password', confirmation: 'settings-test-password' },
  });
  expect(setup.statusCode).toBe(200);
  const setCookies = setup.headers['set-cookie'];
  const cookieLine = (Array.isArray(setCookies) ? setCookies : [String(setCookies)]).find((c) =>
    c.startsWith(`${SESSION_COOKIE}=`),
  );
  const cookie = (cookieLine ?? '').split(';')[0] ?? '';

  return { app, store: opened.store, cookie };
}

describe('Settings REST routes (/api/settings)', () => {
  it('refuses unauthenticated requests with 401 on GET and PATCH', async () => {
    const h = await createSettingsHarness();

    const getRes = await h.app.inject({ method: 'GET', url: '/api/settings' });
    expect(getRes.statusCode).toBe(401);
    expect(getRes.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
    expect(Problem.parse(getRes.json()).code).toBe('unauthenticated');

    const patchRes = await h.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: ORIGIN_HEADERS,
      payload: { theme: 'light' },
    });
    expect(patchRes.statusCode).toBe(401);
    expect(Problem.parse(patchRes.json()).code).toBe('unauthenticated');
  });

  it('reads defaults at revision 0, merges partial patches, and clears fields with null', async () => {
    const h = await createSettingsHarness();

    const initial = await h.app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: h.cookie },
    });
    expect(initial.statusCode).toBe(200);
    expect(SettingsDocument.parse(initial.json())).toEqual({ revision: 0, settings: {} });

    // Tab A sets theme and magnet.
    const patchA = await h.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { theme: 'light', magnet: 'strong', timeZone: 'Europe/Madrid' },
    });
    expect(patchA.statusCode).toBe(200);
    expect(SettingsDocument.parse(patchA.json())).toEqual({
      revision: 1,
      settings: { theme: 'light', magnet: 'strong', timeZone: 'Europe/Madrid' },
    });

    // Tab B edits a different field without sending Tab A's fields: keyed write keeps both.
    const patchB = await h.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { cursor: 'dot', portfolioPrivacy: true },
    });
    expect(patchB.statusCode).toBe(200);
    expect(SettingsDocument.parse(patchB.json())).toEqual({
      revision: 2,
      settings: {
        theme: 'light',
        magnet: 'strong',
        timeZone: 'Europe/Madrid',
        cursor: 'dot',
        portfolioPrivacy: true,
      },
    });

    // Passing `null` removes a field so it reverts to its default.
    const resetField = await h.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { theme: null, timeZone: 'local' },
    });
    expect(resetField.statusCode).toBe(200);
    expect(SettingsDocument.parse(resetField.json())).toEqual({
      revision: 3,
      settings: {
        magnet: 'strong',
        timeZone: 'local',
        cursor: 'dot',
        portfolioPrivacy: true,
      },
    });

    // Subsequent GET reflects the persisted document.
    const readBack = await h.app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: h.cookie },
    });
    expect(readBack.statusCode).toBe(200);
    expect(readBack.json()).toEqual(resetField.json());
  });

  it('rejects empty or invalid patches with 400 invalid_request', async () => {
    const h = await createSettingsHarness();

    const empty = await h.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {},
    });
    expect(empty.statusCode).toBe(400);
    expect(Problem.parse(empty.json()).code).toBe('invalid_request');

    const badTz = await h.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { timeZone: 'not a zone!' },
    });
    expect(badTz.statusCode).toBe(400);
    expect(Problem.parse(badTz.json()).code).toBe('invalid_request');
  });

  it('refuses prototype keys before the patch is read, and stores no field it does not know', async () => {
    const h = await createSettingsHarness();
    const patch = (payload: string) =>
      h.app.inject({
        method: 'PATCH',
        url: '/api/settings',
        headers: { ...ORIGIN_HEADERS, cookie: h.cookie, 'content-type': 'application/json' },
        payload,
      });
    for (const hostile of [
      '{"__proto__":{"theme":"light"}}',
      '{"theme":"light","constructor":{"prototype":{"theme":"light"}}}',
    ]) {
      const refused = await patch(hostile);
      expect(refused.statusCode, hostile).toBe(400);
      expect(Problem.parse(refused.json()).code).toBe('invalid_request');
    }
    const unknown = await patch('{"magnet":"weak","polluted":"<script>alert(1)</script>"}');
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json()).toEqual({ revision: 1, settings: { magnet: 'weak' } });
    expect(({} as { theme?: unknown }).theme).toBeUndefined();
  });

  it('returns 503 storage_unavailable when settings storage is unreadable or unconfigured', async () => {
    const h = await createSettingsHarness();
    h.store.settings.save({ theme: 'light' }, 0);
    h.store.database.run(
      "UPDATE setting SET value = ? WHERE key = 'settings'",
      JSON.stringify({ theme: 'sepia-from-future' }),
    );

    const res = await h.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { magnet: 'weak' },
    });
    expect(res.statusCode).toBe(503);
    expect(Problem.parse(res.json()).code).toBe('storage_unavailable');

    const unconfigured = await createSettingsHarness({ omitRepo: true });
    const missing = await unconfigured.app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: unconfigured.cookie },
    });
    expect(missing.statusCode).toBe(503);
    expect(Problem.parse(missing.json()).code).toBe('storage_unavailable');
  });
});
