// Starts the built Live Market Charts server in fixture mode (`MD_MARKET_FIXTURE=1`,
// `MD_TEST_HOOKS=1`) on an ephemeral localhost port with a fresh temporary data directory, and
// provides typed helpers for first-run setup and the `/api/_test/*` control plane.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** Local-only test password used by the e2e fixture to complete first-run setup. */
export const E2E_TEST_PASSWORD = 'e2e-local-test-password-only';

/** Repository root, two directories above `e2e/support/`. */
export const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

const SERVER_ENTRY = join(REPO_ROOT, 'apps', 'server', 'src', 'main.ts');
const DEFAULT_WEB_DIST = join(REPO_ROOT, 'apps', 'web', 'dist');

export interface TestHookCandle {
  readonly openTime: number;
  readonly closeTime: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

export interface TestHookState {
  readonly nowMs: number;
  readonly offsetMs: number;
  readonly fixture: boolean;
  readonly streamSubscribers: number;
}

export interface TestHookDeliveries {
  readonly recorded: readonly {
    readonly deliveredAt: number;
    readonly event: {
      readonly id: string;
      readonly kind: 'price' | 'pine';
      readonly title: string;
      readonly message: string;
      readonly symbol?: string;
    };
    readonly delivery: {
      readonly push: boolean;
      readonly webhookIds: readonly string[];
    };
  }[];
  readonly events: readonly {
    readonly id: string;
    readonly kind: 'price' | 'pine';
    readonly title: string;
    readonly message: string;
  }[];
  readonly webhooks: readonly {
    readonly endpointId: string;
    readonly name: string;
    readonly deliveries: readonly {
      readonly id: string;
      readonly state: string;
      readonly statusCode?: number;
      readonly error?: string;
    }[];
  }[];
}

export interface StartServerOptions {
  /** Whether to call `/api/auth/setup` with `E2E_TEST_PASSWORD` before returning. Default `true`. */
  readonly autoSetup?: boolean;
  /** Override web bundle directory (default `apps/web/dist`). */
  readonly webRoot?: string;
}

export interface AppServerHandle {
  readonly baseUrl: string;
  readonly dataDir: string;
  readonly password: string;
  /** Session cookie returned by `setupFirstRun()` when `autoSetup` is enabled. */
  readonly cookie: string | null;
  /** Performs first-run password setup against `/api/auth/setup` and returns the session cookie. */
  setupFirstRun(password?: string): Promise<string>;
  /** Authenticated or unauthenticated JSON request to the server with matching `Origin`. */
  apiRequest<T = unknown>(
    method: string,
    path: string,
    options?: { readonly body?: unknown; readonly cookie?: string | null },
  ): Promise<{ readonly status: number; readonly body: T; readonly setCookie: string | null }>;
  /** Reads the fixture clock and stream state from `/api/_test/state`. */
  testState(): Promise<TestHookState>;
  /** Shifts the fixture market clock by `advanceMs`. */
  advanceClock(advanceMs: number): Promise<{ readonly nowMs: number; readonly offsetMs: number }>;
  /** Sets the fixture market clock to `nowMs`. */
  setClock(nowMs: number): Promise<{ readonly nowMs: number; readonly offsetMs: number }>;
  /** Pushes a live quote through the fixture provider stream. */
  pushQuote(input: {
    readonly symbol: string;
    readonly price: number;
    readonly referencePrice?: number;
    readonly volume24h?: number;
    readonly time?: number;
  }): Promise<void>;
  /** Pushes a live kline through the fixture provider stream. */
  pushKline(input: {
    readonly symbol: string;
    readonly base: string;
    readonly candle: TestHookCandle;
  }): Promise<void>;
  /** Waits for the Pine alert runner and alert sink to finish all pending work. */
  flush(): Promise<void>;
  /** Reads recorded alert deliveries, persisted alert events, and webhook delivery rows. */
  deliveries(): Promise<TestHookDeliveries>;
  /** Gracefully stops the server and removes its temporary data directory. */
  stop(): Promise<void>;
}

/** Extracts `"address":"http://127.0.0.1:<port>"` from pino JSON log lines. */
function parseListeningAddress(chunk: string): string | null {
  for (const line of chunk.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed) as { readonly address?: unknown; readonly msg?: unknown };
      if (typeof parsed.address === 'string' && parsed.address.startsWith('http://')) {
        return parsed.address;
      }
    } catch {
      // Ignore partial or non-JSON log fragments.
    }
  }
  return null;
}

async function waitForHealth(baseUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Retry until the listener accepts connections.
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(`Server at ${baseUrl} did not respond to /api/health within ${timeoutMs} ms.`);
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((done) => {
    const force = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
    }, 5_000);
    child.once('exit', () => {
      clearTimeout(force);
      done();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(force);
      done();
    }
  });
}

/**
 * Spawns the server on a free port in fixture mode with a fresh temporary data directory.
 * Fails fast with a clear message if `apps/web/dist` has not been built yet.
 */
export async function startAppServer(options: StartServerOptions = {}): Promise<AppServerHandle> {
  const webRoot = options.webRoot ?? process.env.MD_E2E_WEB_ROOT ?? DEFAULT_WEB_DIST;
  if (!existsSync(join(webRoot, 'index.html'))) {
    throw new Error(
      `Built web app not found at ${webRoot}. Run "pnpm --filter @md/web build" before running e2e tests.`,
    );
  }

  const dataDir = mkdtempSync(join(tmpdir(), 'md-e2e-'));
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER_ENTRY], {
    cwd: join(REPO_ROOT, 'apps', 'server'),
    env: {
      ...process.env,
      MD_DATA_DIR: dataDir,
      MD_HOST: '127.0.0.1',
      MD_PORT: '0',
      MD_WEB_ROOT: webRoot,
      MD_MARKET_FIXTURE: '1',
      MD_TEST_HOOKS: '1',
      MD_LOG_LEVEL: 'info',
      // The flows' webhook receiver (`webhook-receiver.ts`).
      MD_WEBHOOK_PRIVATE_ADDRESSES: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let logs = '';
  const baseUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      rejectUrl(new Error(`Timed out waiting for server to listen.\nLogs:\n${logs}`));
    }, 20_000);

    const onData = (data: Buffer): void => {
      const text = data.toString('utf8');
      logs += text;
      const address = parseListeningAddress(logs);
      if (address !== null && !settled) {
        settled = true;
        clearTimeout(timeout);
        resolveUrl(address);
      }
    };

    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      rejectUrl(error);
    });
    child.once('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      rejectUrl(
        new Error(
          `Server exited before listening (code=${String(code)}, signal=${String(signal)}).\nLogs:\n${logs}`,
        ),
      );
    });
  }).catch(async (error) => {
    await stopChild(child);
    rmSync(dataDir, { recursive: true, force: true });
    throw error;
  });

  await waitForHealth(baseUrl, 10_000);

  let savedCookie: string | null = null;

  const apiRequest = async <T = unknown>(
    method: string,
    path: string,
    reqOptions?: { readonly body?: unknown; readonly cookie?: string | null },
  ): Promise<{ readonly status: number; readonly body: T; readonly setCookie: string | null }> => {
    const headers: Record<string, string> = {
      origin: baseUrl,
    };
    const cookie = reqOptions?.cookie !== undefined ? reqOptions.cookie : savedCookie;
    if (cookie !== null && cookie !== '') {
      headers.cookie = cookie;
    }
    if (reqOptions?.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(reqOptions?.body === undefined ? {} : { body: JSON.stringify(reqOptions.body) }),
    });
    const setCookieRaw = response.headers.get('set-cookie');
    const setCookie = setCookieRaw === null ? null : (setCookieRaw.split(';')[0] ?? null);
    const text = await response.text();
    const parsed = text.length > 0 ? (JSON.parse(text) as T) : (undefined as T);
    return { status: response.status, body: parsed, setCookie };
  };

  const setupFirstRun = async (password: string = E2E_TEST_PASSWORD): Promise<string> => {
    const res = await apiRequest('POST', '/api/auth/setup', {
      body: { password, confirmation: password },
      cookie: null,
    });
    if (res.status !== 200 || res.setCookie === null) {
      throw new Error(
        `First-run setup failed with status ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    savedCookie = res.setCookie;
    return res.setCookie;
  };

  if (options.autoSetup !== false) {
    await setupFirstRun(E2E_TEST_PASSWORD);
  }

  return {
    baseUrl,
    dataDir,
    password: E2E_TEST_PASSWORD,
    get cookie() {
      return savedCookie;
    },
    setupFirstRun,
    apiRequest,
    async testState(): Promise<TestHookState> {
      const res = await apiRequest<TestHookState>('GET', '/api/_test/state', { cookie: null });
      if (res.status !== 200) throw new Error(`GET /api/_test/state failed (${res.status})`);
      return res.body;
    },
    async advanceClock(advanceMs: number) {
      const res = await apiRequest<{ readonly nowMs: number; readonly offsetMs: number }>(
        'POST',
        '/api/_test/clock',
        { body: { advanceMs }, cookie: null },
      );
      if (res.status !== 200) throw new Error(`POST /api/_test/clock failed (${res.status})`);
      return res.body;
    },
    async setClock(nowMs: number) {
      const res = await apiRequest<{ readonly nowMs: number; readonly offsetMs: number }>(
        'POST',
        '/api/_test/clock',
        { body: { nowMs }, cookie: null },
      );
      if (res.status !== 200) throw new Error(`POST /api/_test/clock failed (${res.status})`);
      return res.body;
    },
    async pushQuote(input) {
      const res = await apiRequest('POST', '/api/_test/quote', { body: input, cookie: null });
      if (res.status !== 200) throw new Error(`POST /api/_test/quote failed (${res.status})`);
    },
    async pushKline(input) {
      const res = await apiRequest('POST', '/api/_test/kline', { body: input, cookie: null });
      if (res.status !== 200) throw new Error(`POST /api/_test/kline failed (${res.status})`);
    },
    async flush() {
      const res = await apiRequest('POST', '/api/_test/flush', { cookie: null });
      if (res.status !== 200) throw new Error(`POST /api/_test/flush failed (${res.status})`);
    },
    async deliveries() {
      const res = await apiRequest<TestHookDeliveries>('GET', '/api/_test/deliveries', {
        cookie: null,
      });
      if (res.status !== 200) throw new Error(`GET /api/_test/deliveries failed (${res.status})`);
      return res.body;
    },
    async stop() {
      await stopChild(child);
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
