// The Pine alert HTTP routes through `inject()` with a session: create, read, edit, pause, resume
// and delete, the script check DegenView's arming sheet makes, revisions and the cap. The runner
// here is a stand-in that compiles by rule; the real engine's compile is the composed server's
// test (`compose/market.test.ts`).

import { MAX_ALERTS, PineAlert, type PineAlertCreate, PineAlertList } from '@md/protocol/alert';
import { SESSION_COOKIE } from '@md/protocol/auth';
import type { EntityId, EpochMs } from '@md/protocol/base';
import { Problem } from '@md/protocol/errors';
import type { CompileResult, Diagnostic } from '@md/protocol/pine';
import { DEFAULT_DECLARATION } from '@md/testkit/pine';
import { describe, expect, it, vi } from 'vitest';
import { generateSessionToken, SESSION_TTL_MS } from '../../auth/session.ts';
import type { ServerConfig } from '../../config.ts';
import type { SealedSecret } from '../../contracts/store.ts';
import { MemoryAuthRepository } from '../../contracts/testing/auth.ts';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { MemoryAlertRepository } from '../../contracts/testing/documents.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { MemoryWebhookRepository } from '../../contracts/testing/webhooks.ts';
import { buildApp } from '../../http/app.ts';
import type { PineAlertRunner } from './runner.ts';

const T0: EpochMs = 1_700_000_000_000;
const SOURCE = '//@version=6\nindicator("RSI Cross")\nalert("crossed")';

const AT = { line: 3, column: 1, offset: 30 };
const SYNTAX_ERROR: Diagnostic = {
  code: 'CE10156',
  severity: 'error',
  category: 'syntax',
  message: 'Syntax error at input "plot".',
  range: { start: AT, end: AT },
};

/** A runner that compiles by rule: `broken` does not compile, and no `alert` raises nothing. */
class StandInRunner implements PineAlertRunner {
  readonly compiled: string[] = [];
  readonly saved: PineAlert[] = [];
  readonly removed: EntityId[] = [];
  /** While set, every compile waits for it, as a busy engine thread keeps a check waiting. */
  gate: Promise<void> | undefined;

  start(): void {}
  async stop(): Promise<void> {}
  reload(): void {}
  async idle(): Promise<void> {}
  onAlertSaved(alert: PineAlert): void {
    this.saved.push(alert);
  }
  onAlertRemoved(id: EntityId): void {
    this.removed.push(id);
  }
  async compile(source: string): Promise<CompileResult> {
    this.compiled.push(source);
    await this.gate;
    const at = { start: AT, end: AT };
    return {
      diagnostics: source.includes('broken')
        ? [{ ...SYNTAX_ERROR, severity: 'warning', message: 'A warning first.' }, SYNTAX_ERROR]
        : [],
      declaration: DEFAULT_DECLARATION,
      inputs: [],
      alertSites: source.includes('alert')
        ? [{ frequency: 'once_per_bar', isCondition: false, range: at, title: null, message: null }]
        : [],
    };
  }
}

function payload(overrides: Partial<PineAlertCreate> = {}): PineAlertCreate {
  return {
    scriptName: 'RSI Cross',
    source: SOURCE,
    inputs: { len: { kind: 'int', value: 14 } },
    market: { source: 'binance', symbol: 'BTCUSDT' },
    timeframe: '1h',
    delivery: { push: false, webhookIds: [] },
    ...overrides,
  };
}

async function serve(options: { withRunner?: boolean } = {}) {
  const clock = new ManualClock(T0);
  const alerts = new MemoryAlertRepository();
  const webhooks = new MemoryWebhookRepository();
  const runner = new StandInRunner();
  const auth = new MemoryAuthRepository();
  const { token, tokenHash } = generateSessionToken();
  auth.insertSession({
    tokenHash,
    createdAt: T0,
    lastSeenAt: T0,
    expiresAt: T0 + SESSION_TTL_MS,
  });
  const config: ServerConfig = {
    dataDir: '.',
    host: '127.0.0.1',
    port: 8080,
    trustProxy: false,
    webRoot: '.',
    logLevel: 'info',
  };
  const app = await buildApp({
    config,
    clock,
    logger: new RecordingLogger(),
    auth,
    alerts,
    webhooks,
    ...(options.withRunner === false ? {} : { pineAlertRunner: runner }),
  });
  const origin = { host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' };
  const headers = { ...origin, cookie: `${SESSION_COOKIE}=${token}` };
  const send = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: object) =>
    app.inject({ method, url, headers, ...(body === undefined ? {} : { payload: body }) });
  return { app, clock, alerts, webhooks, runner, origin, send };
}

describe('Pine alert HTTP routes', () => {
  it('requires a session (401) on every Pine alert route', async () => {
    const srv = await serve();
    try {
      const requests = [
        { method: 'GET' as const, url: '/api/alerts/pine' },
        { method: 'POST' as const, url: '/api/alerts/pine', payload: payload() },
        { method: 'GET' as const, url: '/api/alerts/pine/a-1' },
        {
          method: 'PUT' as const,
          url: '/api/alerts/pine/a-1',
          payload: { revision: 0, ...payload() },
        },
        {
          method: 'POST' as const,
          url: '/api/alerts/pine/a-1/state',
          payload: { revision: 0, state: 'paused' },
        },
        { method: 'DELETE' as const, url: '/api/alerts/pine/a-1?revision=0' },
      ];
      for (const request of requests) {
        const res = await srv.app.inject({ ...request, headers: srv.origin });
        expect(res.statusCode, `${request.method} ${request.url}`).toBe(401);
        expect(Problem.parse(res.json()).code).toBe('unauthenticated');
      }
    } finally {
      await srv.app.close();
    }
  });

  it('arms a checked script, lists it, and hands it to the runner', async () => {
    const srv = await serve();
    try {
      expect(PineAlertList.parse((await srv.send('GET', '/api/alerts/pine')).json())).toEqual({
        alerts: [],
      });
      const created = await srv.send('POST', '/api/alerts/pine', payload());
      expect(created.statusCode).toBe(200);
      const alert = PineAlert.parse(created.json());
      expect(alert).toMatchObject({
        scriptName: 'RSI Cross',
        source: SOURCE,
        inputs: { len: { kind: 'int', value: 14 } },
        state: 'active',
        revision: 0,
        createdAt: T0,
        updatedAt: T0,
      });
      expect(alert.error).toBeUndefined();
      expect(srv.runner.compiled).toEqual([SOURCE]);
      expect(srv.runner.saved).toEqual([alert]);
      const listed = PineAlertList.parse((await srv.send('GET', '/api/alerts/pine')).json());
      expect(listed.alerts).toEqual([alert]);
      const fetched = await srv.send('GET', `/api/alerts/pine/${alert.id}`);
      expect(PineAlert.parse(fetched.json())).toEqual(alert);
      expect((await srv.send('GET', '/api/alerts/pine/missing')).statusCode).toBe(404);
    } finally {
      await srv.app.close();
    }
  });

  it('refuses a script that does not compile or raises no alert, as the arming sheet blocks it', async () => {
    const srv = await serve();
    try {
      const broken = await srv.send(
        'POST',
        '/api/alerts/pine',
        payload({ source: 'broken alert' }),
      );
      expect(broken.statusCode).toBe(422);
      const problem = Problem.parse(broken.json());
      expect(problem.code).toBe('pine_compile_error');
      expect(problem.detail).toBe('Line 3: Syntax error at input "plot". (CE10156)');

      const silent = await srv.send(
        'POST',
        '/api/alerts/pine',
        payload({ source: '//@version=6\nindicator("S")\nplot(close)' }),
      );
      expect(silent.statusCode).toBe(422);
      expect(Problem.parse(silent.json()).code).toBe('pine_no_alert_calls');

      const unknownHook = await srv.send(
        'POST',
        '/api/alerts/pine',
        payload({ delivery: { push: false, webhookIds: ['nope'] } }),
      );
      expect(unknownHook.statusCode).toBe(422);
      expect(Problem.parse(unknownHook.json()).code).toBe('unknown_webhook_endpoint');

      const candles = await srv.send('POST', '/api/alerts/pine', {
        ...payload(),
        construction: { chartType: 'candles' },
      });
      expect(candles.statusCode).toBe(400);

      expect(srv.alerts.pine.list()).toEqual([]);
      expect(srv.runner.saved).toEqual([]);
    } finally {
      await srv.app.close();
    }
  });

  it('accepts a known webhook, and a burst of creates cannot pass the cap', async () => {
    const srv = await serve();
    try {
      const hook = srv.webhooks.insert({
        name: 'Hook',
        url: 'https://example.com/hook',
        method: 'POST',
        headers: [],
        isJson: false,
        enabled: true,
        secret: 'sealed:abc' as SealedSecret,
        createdAt: T0,
        updatedAt: T0,
      });
      if (!hook.ok) throw new Error('webhook insert failed');
      for (let i = 0; i < MAX_ALERTS - 3; i += 1) {
        srv.alerts.pine.insert({ ...payload(), state: 'active', createdAt: T0, updatedAt: T0 });
      }
      const delivery = { push: true, webhookIds: [hook.value.id] };
      const hooked = await srv.send('POST', '/api/alerts/pine', payload({ delivery }));
      expect(hooked.statusCode).toBe(200);
      expect(PineAlert.parse(hooked.json()).delivery).toEqual(delivery);
      // Sent together, each waits for its script check: only the room left is taken.
      let open = () => {};
      srv.runner.gate = new Promise((resolve) => {
        open = resolve;
      });
      const sent = Array.from({ length: 4 }, () => srv.send('POST', '/api/alerts/pine', payload()));
      await vi.waitFor(() => expect(srv.runner.compiled).toHaveLength(5));
      open();
      const burst = await Promise.all(sent);
      const statuses = burst.map((res) => res.statusCode).sort();
      expect(statuses).toEqual([200, 200, 409, 409]);
      for (const res of burst.filter((r) => r.statusCode === 409)) {
        expect(Problem.parse(res.json()).code).toBe('alert_limit_reached');
      }
      expect(srv.alerts.pine.list()).toHaveLength(MAX_ALERTS);
    } finally {
      await srv.app.close();
    }
  });

  it('edits at the revision read, checks a new script, and runs a fixed failed alert again', async () => {
    const srv = await serve();
    try {
      const alert = PineAlert.parse((await srv.send('POST', '/api/alerts/pine', payload())).json());
      const stale = await srv.send('PUT', `/api/alerts/pine/${alert.id}`, {
        revision: 5,
        ...payload(),
      });
      expect(stale.statusCode).toBe(409);
      expect(Problem.parse(stale.json())).toMatchObject({ code: 'revision_conflict', revision: 0 });

      // A note alone needs no new check.
      await srv.clock.advance(1_000);
      const noted = await srv.send('PUT', `/api/alerts/pine/${alert.id}`, {
        revision: 0,
        ...payload({ note: 'watch it' }),
      });
      expect(noted.statusCode).toBe(200);
      expect(PineAlert.parse(noted.json())).toMatchObject({
        note: 'watch it',
        revision: 1,
        updatedAt: T0 + 1_000,
        createdAt: T0,
      });
      expect(srv.runner.compiled).toHaveLength(1);

      const refused = await srv.send('PUT', `/api/alerts/pine/${alert.id}`, {
        revision: 1,
        ...payload({ source: 'broken alert' }),
      });
      expect(refused.statusCode).toBe(422);

      // The runner marked it failed; a note keeps it failed, a new script runs it again.
      const held = srv.alerts.pine.get(alert.id) as PineAlert;
      const { revision, ...rest } = held;
      const failed = srv.alerts.pine.update(
        { ...rest, state: 'failed', error: { message: 'Line 4: boom (PINE4009)', at: T0 } },
        revision,
      );
      if (!failed.ok) throw new Error('update failed');
      const stillFailed = await srv.send('PUT', `/api/alerts/pine/${alert.id}`, {
        revision: failed.value.revision,
        ...payload({ note: 'again' }),
      });
      expect(PineAlert.parse(stillFailed.json())).toMatchObject({
        state: 'failed',
        error: { message: 'Line 4: boom (PINE4009)', at: T0 },
      });
      const fixedSource = `${SOURCE}\nplot(close)`;
      const fixed = await srv.send('PUT', `/api/alerts/pine/${alert.id}`, {
        revision: failed.value.revision + 1,
        ...payload({ source: fixedSource }),
      });
      expect(fixed.statusCode).toBe(200);
      const rearmed = PineAlert.parse(fixed.json());
      expect(rearmed.state).toBe('active');
      expect(rearmed.error).toBeUndefined();
      expect(srv.runner.compiled.at(-1)).toBe(fixedSource);
      expect(srv.runner.saved.at(-1)).toEqual(rearmed);
    } finally {
      await srv.app.close();
    }
  });

  it('runs a spent once alert again when it is no longer once', async () => {
    const srv = await serve();
    try {
      const alert = PineAlert.parse(
        (await srv.send('POST', '/api/alerts/pine', payload({ frequency: 'once' }))).json(),
      );
      const { revision, ...rest } = alert;
      const spent = srv.alerts.pine.update(
        { ...rest, state: 'triggered', lastTriggeredAt: T0 },
        revision,
      );
      if (!spent.ok) throw new Error('update failed');
      const stillOnce = await srv.send('PUT', `/api/alerts/pine/${alert.id}`, {
        revision: 1,
        ...payload({ frequency: 'once', note: 'n' }),
      });
      expect(PineAlert.parse(stillOnce.json())).toMatchObject({
        state: 'triggered',
        lastTriggeredAt: T0,
      });
      const everyBar = await srv.send('PUT', `/api/alerts/pine/${alert.id}`, {
        revision: 2,
        ...payload({ frequency: 'once_per_bar' }),
      });
      expect(PineAlert.parse(everyBar.json())).toMatchObject({
        state: 'active',
        lastTriggeredAt: T0,
      });
    } finally {
      await srv.app.close();
    }
  });

  it('pauses and resumes, clearing a failure, and deletes at the revision read', async () => {
    const srv = await serve();
    try {
      const alert = PineAlert.parse((await srv.send('POST', '/api/alerts/pine', payload())).json());
      const { revision, ...rest } = alert;
      const failed = srv.alerts.pine.update(
        {
          ...rest,
          state: 'failed',
          error: { message: 'The script took too long to run.', at: T0 },
        },
        revision,
      );
      if (!failed.ok) throw new Error('update failed');
      const stale = await srv.send('POST', `/api/alerts/pine/${alert.id}/state`, {
        revision: 0,
        state: 'active',
      });
      expect(stale.statusCode).toBe(409);

      const paused = await srv.send('POST', `/api/alerts/pine/${alert.id}/state`, {
        revision: 1,
        state: 'paused',
      });
      expect(paused.statusCode).toBe(200);
      const pausedAlert = PineAlert.parse(paused.json());
      expect(pausedAlert.state).toBe('paused');
      expect(pausedAlert.error).toBeUndefined();
      expect(srv.runner.saved.at(-1)).toEqual(pausedAlert);

      const resumed = await srv.send('POST', `/api/alerts/pine/${alert.id}/state`, {
        revision: 2,
        state: 'active',
      });
      expect(PineAlert.parse(resumed.json()).state).toBe('active');
      expect(srv.runner.saved.at(-1)?.state).toBe('active');

      const staleDelete = await srv.send('DELETE', `/api/alerts/pine/${alert.id}?revision=1`);
      expect(staleDelete.statusCode).toBe(409);
      const deleted = await srv.send('DELETE', `/api/alerts/pine/${alert.id}?revision=3`);
      expect(deleted.statusCode).toBe(204);
      expect(srv.runner.removed).toEqual([alert.id]);
      expect((await srv.send('GET', `/api/alerts/pine/${alert.id}`)).statusCode).toBe(404);
    } finally {
      await srv.app.close();
    }
  });

  it('answers 503 for a script check when no runner is composed', async () => {
    const srv = await serve({ withRunner: false });
    try {
      const res = await srv.send('POST', '/api/alerts/pine', payload());
      expect(res.statusCode).toBe(503);
      expect(Problem.parse(res.json()).code).toBe('storage_unavailable');
    } finally {
      await srv.app.close();
    }
  });
});
