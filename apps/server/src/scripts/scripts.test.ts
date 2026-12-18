// Ported from DegenView src/pine_studio/library/demo.rs (GPL-3.0-only).
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_COOKIE } from '@md/protocol/auth';
import { Problem } from '@md/protocol/errors';
import { type CompileResult, Script, ScriptList } from '@md/protocol/pine';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../config.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { dataFiles, openDataStore } from '../db/index.ts';
import { buildApp } from '../http/app.ts';
import { PROBLEM_CONTENT_TYPE } from '../http/problem.ts';
import {
  DEMO_SCRIPTS,
  detectDeclaredScriptType,
  type ScriptCompiler,
  seedDemoScripts,
} from './index.ts';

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

async function createScriptsHarness(options?: {
  readonly dir?: string;
  readonly pine?: ScriptCompiler;
}) {
  const ownDir = options?.dir === undefined;
  const dir = options?.dir ?? mkdtempSync(join(tmpdir(), 'md-s04-scripts-'));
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
    scripts: opened.store.scripts,
    ...(options?.pine === undefined ? {} : { pine: options.pine }),
  });

  cleanups.push(async () => {
    await app.close();
    opened.store.close();
    if (ownDir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Set up password if first run on this data dir, otherwise log in.
  const status = await app.inject({ method: 'GET', url: '/api/auth/setup' });
  const needsSetup = (status.json() as { needsSetup: boolean }).needsSetup;
  const authRes = await app.inject({
    method: 'POST',
    url: needsSetup ? '/api/auth/setup' : '/api/auth/login',
    headers: ORIGIN_HEADERS,
    payload: needsSetup
      ? { password: 'scripts-test-password', confirmation: 'scripts-test-password' }
      : { password: 'scripts-test-password' },
  });
  expect(authRes.statusCode).toBe(200);
  const setCookies = authRes.headers['set-cookie'];
  const cookieLine = (Array.isArray(setCookies) ? setCookies : [String(setCookies)]).find((c) =>
    c.startsWith(`${SESSION_COOKIE}=`),
  );
  const cookie = (cookieLine ?? '').split(';')[0] ?? '';

  return { dir, app, store: opened.store, clock, cookie };
}

/**
 * SHA-256 of DegenView's 9 demo scripts (`src/pine_studio/library/demos` at commit f3b55525),
 * with LF line ends and a final newline. Kept so tests confirm none of the bundled demos is
 * DegenView's and for PT-11c's library migration.
 */
const DEGEN_VIEW_DEMO_SHA256: Readonly<Record<string, string>> = {
  'Bollinger Squeeze': '29c761f59ba12a67f89e0dacab45ed19df143e718209bce547103fa2854f74ab',
  'EMA Cross Strategy': '2d633e8863b647e286010ac04b4f6ced19e9958a02ad5861fe762461117cc0cd',
  'EMA Cross': '6d4fa7ac9e76a41268da46af4c7f1ccd731012a91248382db5829a72403bd0f6',
  'Higher Timeframe Trend': 'e4506d16177d665bb8414ead39130e7660b009f6c53f4e0a3923ff9a31a919d4',
  'MACD Histogram': 'a4187c860048ff5c8d01ada1a13bd8ad4dd3b11015f4ea7f186d89ba7eba1819',
  'Pivot Levels': 'c01b1cdc0a4a417f3d3bd38a293b69d0629793789a0768e1094178a7be712d4d',
  'RSI Zones': '5c4c7e1b7d1519361c6856e569f6b65602c8fa01a8c2f5bfe41ae88b5d454df9',
  'Stats Table': '425e069f9d4ba531505c1c1d0d25d38e26516d093c25ccc3492d6ca184aa546d',
  'Volume Spike Alert': '146f7587f39ffd5129eabdc46b3e13d23946a18b842094a8408e8630423323f3',
};

describe('Bundled demo Pine scripts', () => {
  it('replaces all 9 DegenView demo scripts with originals whose kinds match declarations', () => {
    expect(DEMO_SCRIPTS.map((demo) => demo.name).sort()).toEqual(
      Object.keys(DEGEN_VIEW_DEMO_SHA256).sort(),
    );
    for (const demo of DEMO_SCRIPTS) {
      const digest = createHash('sha256').update(demo.source, 'utf8').digest('hex');
      expect(digest, demo.name).not.toBe(DEGEN_VIEW_DEMO_SHA256[demo.name]);
      expect(detectDeclaredScriptType(demo.source), demo.name).toBe(demo.kind);
      expect(demo.source, demo.name).not.toMatch(/degen\s*view/i);
    }
  });

  // Ported literally from DegenView `src/pine_studio/library/demo.rs`.
  it('demos_add_once_and_types_follow_declarations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-s04-demo-port-'));
    const clock = new ManualClock(1_700_000_000_000);
    const logger = new RecordingLogger();
    const opened = openDataStore(dataFiles(dir).data, logger);
    if (!opened.ok) throw new Error(`openDataStore failed: ${opened.error.kind}`);
    cleanups.push(() => {
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    expect(seedDemoScripts(opened.store.scripts, clock, logger)).toEqual({
      ok: true,
      value: true,
    });
    expect(opened.store.scripts.list()).toHaveLength(9);

    expect(seedDemoScripts(opened.store.scripts, clock, logger)).toEqual({
      ok: true,
      value: false,
    });
    const all = opened.store.scripts.list();
    expect(all).toHaveLength(9);
    const strategy = all.find((s) => s.name === 'EMA Cross Strategy');
    expect(strategy).toBeDefined();
    expect(strategy?.kind).toBe('strategy');
  });

  it('detectDeclaredScriptType ignores comments, strings, and member calls, and returns undefined on missing/duplicate declarations', () => {
    expect(detectDeclaredScriptType('//@version=6\nindicator("A")\nplot(close)')).toBe('indicator');
    expect(
      detectDeclaredScriptType(
        '//@version=6\n// indicator("commented")\ns = "library(\\"quoted\\")"\nstrategy("Real")\nstrategy.entry("L", strategy.long)',
      ),
    ).toBe('strategy');
    expect(detectDeclaredScriptType('//@version=6\nlibrary("MyLib")\nexport f() => 1')).toBe(
      'library',
    );
    expect(detectDeclaredScriptType('//@version=6\nfoo.strategy("not a declaration")')).toBe(
      undefined,
    );
    expect(detectDeclaredScriptType('//@version=6\nplot(close)')).toBe(undefined);
    expect(detectDeclaredScriptType('//@version=6\nindicator("A")\nstrategy("B")')).toBe(undefined);
  });
});

describe('Scripts REST routes (/api/scripts)', () => {
  it('requires a signed-in session (401) on every script route', async () => {
    const h = await createScriptsHarness();

    const unauthRequests: ReadonlyArray<{
      readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      readonly url: string;
      readonly payload?: Record<string, unknown>;
    }> = [
      { method: 'GET', url: '/api/scripts' },
      { method: 'GET', url: '/api/scripts/scr-1' },
      { method: 'POST', url: '/api/scripts', payload: { name: 'New', source: '' } },
      { method: 'PATCH', url: '/api/scripts/scr-1', payload: { revision: 0, name: 'X' } },
      { method: 'DELETE', url: '/api/scripts/scr-1' },
      { method: 'POST', url: '/api/scripts/scr-1/duplicate', payload: {} },
    ];

    for (const req of unauthRequests) {
      const res = await h.app.inject({
        method: req.method,
        url: req.url,
        headers: req.method === 'GET' ? {} : ORIGIN_HEADERS,
        ...(req.payload === undefined ? {} : { payload: req.payload }),
      });
      expect(res.statusCode, `${req.method} ${req.url}`).toBe(401);
      expect(res.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
      expect(Problem.parse(res.json()).code).toBe('unauthenticated');
    }
  });

  it('seeds the 9 demo scripts once across restarts and never re-seeds after deletion', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-s04-scripts-restart-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    // First boot seeds all 9 demos, sorted by name, without source in list summaries.
    const first = await createScriptsHarness({ dir });
    const list1 = await first.app.inject({
      method: 'GET',
      url: '/api/scripts',
      headers: { cookie: first.cookie },
    });
    expect(list1.statusCode).toBe(200);
    const parsed1 = ScriptList.parse(list1.json());
    expect(parsed1.scripts).toHaveLength(9);
    expect('source' in (parsed1.scripts[0] ?? {})).toBe(false);
    expect(parsed1.scripts.map((s) => s.name)).toEqual([
      'Bollinger Squeeze',
      'EMA Cross',
      'EMA Cross Strategy',
      'Higher Timeframe Trend',
      'MACD Histogram',
      'Pivot Levels',
      'RSI Zones',
      'Stats Table',
      'Volume Spike Alert',
    ]);
    expect(parsed1.scripts.find((s) => s.name === 'EMA Cross Strategy')?.kind).toBe('strategy');

    // Delete every seeded demo script.
    for (const item of parsed1.scripts) {
      const del = await first.app.inject({
        method: 'DELETE',
        url: `/api/scripts/${item.id}`,
        headers: { ...ORIGIN_HEADERS, cookie: first.cookie },
      });
      expect(del.statusCode).toBe(204);
    }

    await first.app.close();
    first.store.close();

    // Second boot on the same database must NOT re-seed the demos.
    const second = await createScriptsHarness({ dir });
    const list2 = await second.app.inject({
      method: 'GET',
      url: '/api/scripts',
      headers: { cookie: second.cookie },
    });
    expect(list2.statusCode).toBe(200);
    expect(ScriptList.parse(list2.json())).toEqual({ scripts: [] });
  });

  it('supports create, get, update with revision check, duplicate with disambiguation, and delete', async () => {
    const h = await createScriptsHarness();

    // Create a library script.
    const createdRes = await h.app.inject({
      method: 'POST',
      url: '/api/scripts',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        name: 'Math Helpers',
        source: '//@version=6\nlibrary("Math Helpers")\nexport double(float x) => x * 2\n',
      },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = Script.parse(createdRes.json());
    expect(created.kind).toBe('library');
    expect(created.revision).toBe(0);

    // GET /api/scripts/:id returns full script including source; unknown id -> 404.
    const getRes = await h.app.inject({
      method: 'GET',
      url: `/api/scripts/${created.id}`,
      headers: { cookie: h.cookie },
    });
    expect(getRes.statusCode).toBe(200);
    expect(Script.parse(getRes.json())).toEqual(created);

    const missing = await h.app.inject({
      method: 'GET',
      url: '/api/scripts/missing-id',
      headers: { cookie: h.cookie },
    });
    expect(missing.statusCode).toBe(404);
    expect(Problem.parse(missing.json()).code).toBe('not_found');

    // PATCH with incomplete mid-edit source (no declaration) keeps existing `kind`.
    await h.clock.advance(1_000);
    const midEdit = await h.app.inject({
      method: 'PATCH',
      url: `/api/scripts/${created.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: 0, source: '//@version=6\n// editing...' },
    });
    expect(midEdit.statusCode).toBe(200);
    const afterMid = Script.parse(midEdit.json());
    expect(afterMid.revision).toBe(1);
    expect(afterMid.kind).toBe('library');

    // PATCH changing declaration to strategy updates `kind` and `name`.
    const toStrategy = await h.app.inject({
      method: 'PATCH',
      url: `/api/scripts/${created.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        revision: 1,
        name: 'My Strat',
        source: '//@version=6\nstrategy("My Strat")\nstrategy.entry("L", strategy.long)\n',
      },
    });
    expect(toStrategy.statusCode).toBe(200);
    const strat = Script.parse(toStrategy.json());
    expect(strat.revision).toBe(2);
    expect(strat.name).toBe('My Strat');
    expect(strat.kind).toBe('strategy');

    // Stale revision on PATCH -> 409 revision_conflict with current revision.
    const stale = await h.app.inject({
      method: 'PATCH',
      url: `/api/scripts/${created.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: 0, name: 'Stale Name' },
    });
    expect(stale.statusCode).toBe(409);
    expect(Problem.parse(stale.json())).toMatchObject({
      code: 'revision_conflict',
      revision: 2,
    });

    // Duplicate twice without explicit names -> disambiguated `"My Strat copy"`, `"My Strat copy 2"`.
    const dup1 = Script.parse(
      (
        await h.app.inject({
          method: 'POST',
          url: `/api/scripts/${created.id}/duplicate`,
          headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
          payload: {},
        })
      ).json(),
    );
    expect(dup1.name).toBe('My Strat copy');
    expect(dup1.kind).toBe('strategy');
    expect(dup1.source).toBe(strat.source);
    expect(dup1.revision).toBe(0);

    const dup2 = Script.parse(
      (
        await h.app.inject({
          method: 'POST',
          url: `/api/scripts/${created.id}/duplicate`,
          headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
          payload: {},
        })
      ).json(),
    );
    expect(dup2.name).toBe('My Strat copy 2');

    // Duplicate with explicit custom name.
    const dupCustom = Script.parse(
      (
        await h.app.inject({
          method: 'POST',
          url: `/api/scripts/${created.id}/duplicate`,
          headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
          payload: { name: 'Experiment' },
        })
      ).json(),
    );
    expect(dupCustom.name).toBe('Experiment');

    // Delete removes script and returns 204; deleting again returns 404.
    const del1 = await h.app.inject({
      method: 'DELETE',
      url: `/api/scripts/${dupCustom.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
    });
    expect(del1.statusCode).toBe(204);

    const del2 = await h.app.inject({
      method: 'DELETE',
      url: `/api/scripts/${dupCustom.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
    });
    expect(del2.statusCode).toBe(404);
  });

  it('uses an injected Pine compiler for script kind and respects PINE3001 on updates', async () => {
    const compiledSources: string[] = [];
    const fakePine: ScriptCompiler = {
      async compile(source: string): Promise<CompileResult> {
        compiledSources.push(source);
        const hasMissing = source.includes('NO_DECL');
        return {
          diagnostics: hasMissing
            ? [
                {
                  code: 'PINE3001',
                  severity: 'error',
                  category: 'semantic',
                  message: 'Missing declaration',
                  range: {
                    start: { line: 1, column: 1, offset: 0 },
                    end: { line: 1, column: 1, offset: 0 },
                  },
                },
              ]
            : [],
          declaration: {
            scriptType: source.includes('STRATEGY_TOKEN') ? 'strategy' : 'indicator',
            pineVersion: 6,
            title: 'Test',
            shortTitle: null,
            overlay: false,
            format: null,
            precision: null,
            maxBarsBack: null,
            maxLinesCount: null,
            maxLabelsCount: null,
            maxBoxesCount: null,
            maxPolylinesCount: null,
            behindChart: null,
            strategy: null,
          },
          inputs: [],
          alertSites: [],
        };
      },
    };

    const h = await createScriptsHarness({ pine: fakePine });

    const created = Script.parse(
      (
        await h.app.inject({
          method: 'POST',
          url: '/api/scripts',
          headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
          payload: { name: 'Compiled Strat', source: '// STRATEGY_TOKEN' },
        })
      ).json(),
    );
    expect(created.kind).toBe('strategy');
    expect(compiledSources).toEqual(['// STRATEGY_TOKEN']);

    // PINE3001 keeps the existing `strategy` kind instead of resetting to `indicator`.
    const updated = Script.parse(
      (
        await h.app.inject({
          method: 'PATCH',
          url: `/api/scripts/${created.id}`,
          headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
          payload: { revision: 0, source: '// NO_DECL' },
        })
      ).json(),
    );
    expect(updated.kind).toBe('strategy');
    expect(compiledSources).toHaveLength(2);
  });
});
