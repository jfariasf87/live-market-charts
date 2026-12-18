// Test support for the market routes: the server's app on a temporary directory, signed in once, so
// a route test can call through `inject()` with a session and without one. Only tests import it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_COOKIE } from '@md/protocol/auth';
import type { FastifyInstance } from 'fastify';
import type { ServerConfig } from '../../config.ts';
import type { Clock } from '../../contracts/clock.ts';
import { MemoryAuthRepository } from '../../contracts/testing/auth.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { buildApp } from '../../http/app.ts';
import type { AppDeps } from '../../http/route.ts';

/** The headers every request of a signed-in browser carries: the host, the origin, the session. */
export interface SignedInApp {
  readonly app: FastifyInstance;
  /** A browser's own headers without a session: the host and its origin, which mutations need. */
  readonly origin: Readonly<Record<string, string>>;
  /** The same with the session's cookie. */
  readonly headers: Readonly<Record<string, string>>;
  close(): Promise<void>;
}

/** The app with `deps`' services, and a session to call it with. */
export async function signedInApp(
  clock: Clock,
  deps: Omit<AppDeps, 'config' | 'clock' | 'logger' | 'auth'>,
): Promise<SignedInApp> {
  const dir = mkdtempSync(join(tmpdir(), 'md-market-http-'));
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
    logger: new RecordingLogger(),
    auth: new MemoryAuthRepository(),
    ...deps,
  });
  const origin = { host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' };
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: origin,
    payload: { password: 'market-test-password', confirmation: 'market-test-password' },
  });
  const cookies = setup.headers['set-cookie'];
  const line = (Array.isArray(cookies) ? cookies : [String(cookies)]).find((cookie) =>
    cookie.startsWith(`${SESSION_COOKIE}=`),
  );
  if (setup.statusCode !== 200 || line === undefined) {
    throw new Error(`setting up a session failed: HTTP ${setup.statusCode}`);
  }
  return {
    app,
    origin,
    headers: { ...origin, cookie: line.split(';')[0] ?? '' },
    close: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
