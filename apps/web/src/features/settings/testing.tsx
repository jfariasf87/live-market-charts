// Test support for the settings page: the shell's fake server with the routes the page calls (the
// settings document's keyed writes, the sessions and the password), each able to fail or wait when
// a test says so; the page rendered at a path; and the
// finders a person's eye stands in for (a switch by its name, a pull-down by its label). Only
// tests import it.
import type { Session } from '@md/protocol/auth';
import { SOURCE_IDS, type SourceId } from '@md/protocol/base';
import type { ErrorCode } from '@md/protocol/errors';
import type { ProviderKeys, ProviderStatus } from '@md/protocol/market';
import type { SettingsDocument, SettingsPatch } from '@md/protocol/settings';
import { act } from 'react';
import { FakeServer, FakeTimers, problemOf, renderApp, settle } from '../../app/testing.tsx';
import { settingsFeature } from './feature.tsx';

function json(status: number, body: unknown, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': contentType } });
}

function problem(code: ErrorCode): Response {
  return json(problemOf(code).status, problemOf(code), 'application/problem+json');
}

/** A route's way to fail, or to wait, while a test asks it to. */
interface Trouble {
  failure?: ErrorCode | 'offline' | undefined;
  held?: Promise<void> | undefined;
}

/** Waits while `trouble` holds the route, then answers its failure, or nothing to say. */
async function troubled(trouble: Trouble): Promise<Response | null> {
  if (trouble.held !== undefined) await trouble.held;
  if (trouble.failure === 'offline') throw new TypeError('Failed to fetch');
  return trouble.failure === undefined ? null : problem(trouble.failure);
}

const THIS_SESSION: Session = {
  id: 'session-1',
  current: true,
  createdAt: 1_700_000_000_000,
  lastSeenAt: 1_700_000_600_000,
  expiresAt: 1_702_000_000_000,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  address: '192.168.1.20',
};

export const OTHER_SESSION: Session = {
  id: 'session-2',
  current: false,
  createdAt: 1_699_000_000_000,
  lastSeenAt: 1_699_500_000_000,
  expiresAt: 1_701_000_000_000,
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
};

/** The test password the fake server is set up with. */
export const PASSWORD = 'an old test passphrase';

/** The shell's fake server, with the settings page's routes. */
export class SettingsServer extends FakeServer {
  revision = 1;
  /** Every `PATCH /settings` body, in order. */
  readonly patches: SettingsPatch[] = [];
  readonly readSettings: Trouble = {};
  readonly writeSettings: Trouble = {};
  sessions: Session[] = [THIS_SESSION, OTHER_SESSION];
  readonly readSessions: Trouble = {};
  providers: ProviderStatus[] = SOURCE_IDS.map((source) =>
    source === 'alpaca' || source === 'coin_market_cap'
      ? { source, state: 'missing_key' }
      : { source, state: 'available' },
  );
  providerKeys: ProviderKeys = {
    alpaca: { isSet: false },
    coin_market_cap: { isSet: false },
    kalshi: { isSet: false },
  };
  readonly #shell: typeof fetch = (this as FakeServer).fetch;

  constructor() {
    super();
    this.password = PASSWORD;
    this.signedIn = true;
  }

  #document(): SettingsDocument {
    return { revision: this.revision, settings: this.settings };
  }

  async #route(
    method: string,
    path: string,
    body: Record<string, unknown>,
  ): Promise<Response | null> {
    switch (`${method} ${path}`) {
      case 'GET /api/settings':
        return (await troubled(this.readSettings)) ?? json(200, this.#document());
      case 'PATCH /api/settings': {
        this.patches.push(body as SettingsPatch);
        // A write is decided as it arrives and answered when its hold ends, so a test can have
        // the answers come back in another order than the writes went.
        const { failure, held } = this.writeSettings;
        if (failure !== undefined) {
          if (held !== undefined) await held;
          if (failure === 'offline') throw new TypeError('Failed to fetch');
          return problem(failure);
        }
        const next: Record<string, unknown> = { ...this.settings };
        for (const [key, value] of Object.entries(body)) {
          if (value === null) delete next[key];
          else next[key] = value;
        }
        this.settings = next;
        this.revision += 1;
        const answer = json(200, this.#document());
        if (held !== undefined) await held;
        return answer;
      }
      case 'GET /api/auth/sessions':
        return (await troubled(this.readSessions)) ?? json(200, { sessions: this.sessions });
      case 'POST /api/auth/password':
        if (body.currentPassword !== this.password) return problem('invalid_credentials');
        this.password = String(body.newPassword);
        this.sessions = this.sessions.filter((session) => session.current);
        return new Response(null, { status: 204 });
      case 'GET /api/market/providers':
        return json(200, { providers: this.providers });
      case 'GET /api/market/provider-keys':
        return json(200, this.providerKeys);
      case 'PUT /api/market/provider-keys/kalshi':
        this.providerKeys = { ...this.providerKeys, kalshi: { isSet: true } };
        return json(200, this.providerKeys);
      case 'DELETE /api/market/provider-keys/kalshi':
        this.providerKeys = { ...this.providerKeys, kalshi: { isSet: false } };
        return json(200, this.providerKeys);
      case 'POST /api/market/provider-keys/kalshi/test':
        return json(200, { ok: true });
      case 'PUT /api/market/provider-keys/alpaca':
        this.providerKeys = { ...this.providerKeys, alpaca: { isSet: true } };
        return json(200, this.providerKeys);
      case 'DELETE /api/market/provider-keys/alpaca':
        this.providerKeys = { ...this.providerKeys, alpaca: { isSet: false } };
        return json(200, this.providerKeys);
      case 'POST /api/market/provider-keys/alpaca/test':
        return json(200, { ok: true });
      case 'PUT /api/market/provider-keys/coin_market_cap':
        this.providerKeys = { ...this.providerKeys, coin_market_cap: { isSet: true } };
        return json(200, this.providerKeys);
      case 'DELETE /api/market/provider-keys/coin_market_cap':
        this.providerKeys = { ...this.providerKeys, coin_market_cap: { isSet: false } };
        return json(200, this.providerKeys);
      case 'POST /api/market/provider-keys/coin_market_cap/test':
        return json(200, { ok: true });
      default:
        break;
    }
    const toggled = /^\/api\/market\/providers\/([^/]+)$/.exec(path);
    if (method === 'PUT' && toggled !== null) {
      const source = decodeURIComponent(toggled[1] ?? '') as SourceId;
      const enabled = body.enabled === true;
      this.providers = this.providers.map((item) =>
        item.source === source ? { source, state: enabled ? 'available' : 'disabled' } : item,
      );
      return json(200, { providers: this.providers });
    }
    const revoked = /^\/api\/auth\/sessions\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && revoked !== null) {
      const id = decodeURIComponent(revoked[1] ?? '');
      const session = this.sessions.find((each) => each.id === id);
      if (session === undefined) return problem('not_found');
      this.sessions = this.sessions.filter((each) => each.id !== id);
      if (session.current) this.signedIn = false;
      return new Response(null, { status: 204 });
    }
    return null;
  }

  override readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const mine =
      url.pathname === '/api/settings' ||
      url.pathname.startsWith('/api/auth/sessions') ||
      url.pathname === '/api/auth/password' ||
      url.pathname.startsWith('/api/market/providers') ||
      url.pathname.startsWith('/api/market/provider-keys');
    if (!mine) return this.#shell(input, init);
    this.calls.push(`${method} ${url.pathname}`);
    if (this.offline) throw new TypeError('Failed to fetch');
    if (!this.signedIn) return problem('unauthenticated');
    return (await this.#route(method, url.pathname, body)) ?? problem('not_found');
  };
}

/** Lets the page run until `done` holds: its code arrives by a dynamic import, in real time. */
export async function until(done: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('The page never got there.');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  await settle();
}

/** The app at `path` over `server`, with the settings feature on the test's timers. */
export async function renderSettings(
  path: string,
  server: SettingsServer = new SettingsServer(),
  options: Pick<Parameters<typeof renderApp>[0], 'features' | 'catalogs'> & {
    readonly ready?: () => boolean;
  } = {},
) {
  const timers = new FakeTimers();
  const app = renderApp({
    server,
    path,
    timers,
    features: [settingsFeature({ timer: timers.timer }), ...(options.features ?? [])],
    ...(options.catalogs === undefined ? {} : { catalogs: options.catalogs }),
  });
  await until(
    options.ready ??
      (() =>
        document.querySelector('h1') !== null &&
        !document.querySelector('[aria-label^="Loading"]')),
  );
  return { ...app, server, timers };
}

/** The switch whose name is `name`. */
export function switchNamed(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].filter(
    (each) => {
      const label = document.getElementById(each.getAttribute('aria-labelledby') ?? '');
      return label?.textContent === name;
    },
  );
  if (found.length !== 1) throw new Error(`${found.length} switches are named ${name}.`);
  return found[0] as HTMLButtonElement;
}

/** The pull-down a label names. */
export function selectLabelled(label: string): HTMLSelectElement {
  const element = [...document.querySelectorAll('label')].find(
    (each) => each.textContent?.trim() === label,
  );
  const target = element?.htmlFor ? document.getElementById(element.htmlFor) : null;
  if (!(target instanceof HTMLSelectElement)) throw new Error(`No pull-down is labelled ${label}.`);
  return target;
}

/** Picks `value` in `select`, as a person choosing it. */
export async function pick(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** Moves the focus out of `input`, as a tap elsewhere does. */
export async function leave(input: HTMLInputElement): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    input.dispatchEvent(new FocusEvent('blur'));
  });
}

/** Lets the test's timers run `ms` on, and what they start settle. */
export async function wait(timers: FakeTimers, ms: number): Promise<void> {
  await act(async () => timers.advance(ms));
  await settle();
}
