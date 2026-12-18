// Test support for the web app: rendering into the document with React's act(), finding what a
// person would find (by text, by label, by role), typing and clicking as they would, a fake server
// for the routes the shell calls, a fake WebSocket, and timers a test moves. Only tests import it.
import type { Session, SetupStatus } from '@md/protocol/auth';
import type { Problem } from '@md/protocol/errors';
import { ERROR_STATUS, ERROR_TITLES, type ErrorCode, problemType } from '@md/protocol/errors';
import type { Settings, SettingsDocument } from '@md/protocol/settings';
import { QueryClient } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { ApiClient } from '../api/client.ts';
import type { CatalogLoader } from '../i18n/index.ts';
import type { Timer } from '../ws/socket.ts';
import { App } from './App.tsx';
import type { AppExtensions } from './extensions.ts';
import type { Feature } from './feature.ts';
import { appRoutes } from './router.tsx';
import type { Services } from './services.tsx';

export { untranslated } from '../i18n/test/untranslated.ts';

/** Something rendered, until it is unmounted. */
export interface Rendered {
  readonly container: HTMLElement;
  rerender(ui: ReactNode): void;
  unmount(): void;
}

const mounted = new Set<() => void>();

/** Renders `ui` into a new element of the document. */
export function render(ui: ReactNode): Rendered {
  const container = document.createElement('div');
  document.body.append(container);
  let root: Root | null = null;
  act(() => {
    root = createRoot(container);
    root.render(ui);
  });
  const unmount = () => {
    act(() => root?.unmount());
    container.remove();
    mounted.delete(unmount);
  };
  mounted.add(unmount);
  return { container, rerender: (next) => act(() => root?.render(next)), unmount };
}

/** Unmounts everything a test rendered. */
export function cleanup(): void {
  for (const unmount of [...mounted]) unmount();
  document.body.innerHTML = '';
}

/** Lets promises, effects and state updates run their course. */
export async function settle(rounds = 8): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function normalise(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

/** Every element whose own text is `text` (or matches it), deepest first. */
export function allByText(text: string | RegExp, root: ParentNode = document.body): HTMLElement[] {
  const matches = (value: string) => (typeof text === 'string' ? value === text : text.test(value));
  return [...root.querySelectorAll<HTMLElement>('*')].filter(
    (element) =>
      matches(normalise(element.textContent)) &&
      ![...element.children].some((child) => matches(normalise(child.textContent))),
  );
}

/** The one element whose text is `text`; fails without exactly one. */
export function byText(text: string | RegExp, root: ParentNode = document.body): HTMLElement {
  const found = allByText(text, root);
  if (found.length !== 1) throw new Error(`${found.length} elements read ${String(text)}.`);
  return found[0] as HTMLElement;
}

/** Whether some element reads `text`. */
export function hasText(text: string | RegExp, root: ParentNode = document.body): boolean {
  return allByText(text, root).length > 0;
}

/** The input a label names. */
export function byLabel(label: string, root: ParentNode = document.body): HTMLInputElement {
  const element = [...root.querySelectorAll('label')].find(
    (each) => normalise(each.textContent) === label,
  );
  const target = element?.htmlFor ? document.getElementById(element.htmlFor) : null;
  if (!(target instanceof HTMLInputElement)) throw new Error(`No field is labelled ${label}.`);
  return target;
}

/** The button that reads `name` (its text or its label). */
export function button(name: string, root: ParentNode = document.body): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].filter(
    (each) => normalise(each.textContent) === name || each.getAttribute('aria-label') === name,
  );
  if (found.length !== 1) throw new Error(`${found.length} buttons read ${name}.`);
  return found[0] as HTMLButtonElement;
}

/** Types `value` into `input`, as a person replacing its text. */
export async function type(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** Clicks `element`. */
export async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

/** Submits the form `element` is in, as Enter in a field does. */
export async function submit(element: HTMLElement): Promise<void> {
  const form = element.closest('form');
  if (form === null) throw new Error('Not in a form.');
  await act(async () => {
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
  });
}

// MARK: Timers

/** Timers a test moves (`advance`), for the socket's waits. */
export class FakeTimers {
  now = 0;
  readonly #pending: { at: number; callback: () => void; cancelled: boolean }[] = [];

  readonly timer: Timer = (ms, callback) => {
    const entry = { at: this.now + ms, callback, cancelled: false };
    this.#pending.push(entry);
    return () => {
      entry.cancelled = true;
    };
  };

  /** Lets `ms` pass, running what falls due in order. */
  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = this.#pending
        .filter((entry) => !entry.cancelled && entry.at <= until)
        .sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      due.cancelled = true;
      this.now = due.at;
      due.callback();
    }
    this.now = until;
  }

  /** How many timers wait. */
  get waiting(): number {
    return this.#pending.filter((entry) => !entry.cancelled).length;
  }
}

// MARK: The WebSocket

/** A WebSocket a test drives: it opens, answers and closes when told. */
export class FakeWebSocket extends EventTarget {
  static readonly made: FakeWebSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readonly url: string;
  readonly sent: unknown[] = [];
  readyState = 0;

  constructor(url: string) {
    super();
    this.url = url;
    FakeWebSocket.made.push(this);
  }

  /** The newest socket made. */
  static last(): FakeWebSocket {
    const socket = FakeWebSocket.made.at(-1);
    if (socket === undefined) throw new Error('No socket was made.');
    return socket;
  }

  static reset(): void {
    FakeWebSocket.made.length = 0;
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    this.readyState = 3;
  }

  /** The server accepts it. */
  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }

  /** The server sends `message`. */
  receive(message: unknown): void {
    this.dispatchEvent(
      new MessageEvent('message', {
        data: typeof message === 'string' ? message : JSON.stringify(message),
      }),
    );
  }

  /** The connection ends with `code`. */
  closeWith(code: number): void {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }
}

// MARK: The server

/** A problem as the server writes it. */
export function problemOf(code: ErrorCode, extra: Partial<Problem> = {}): Problem {
  return {
    type: problemType(code),
    title: ERROR_TITLES[code],
    status: ERROR_STATUS[code],
    code,
    ...extra,
  };
}

function json(status: number, body: unknown, type = 'application/json'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
}

/** What the fake server holds and answers with. */
export class FakeServer {
  password: string | null = null;
  /** The code setup takes from this browser, which is then not on the server's computer. */
  setupCode: string | null = null;
  /** Whether the status says so; a server can learn it only at the setup itself. */
  tellsCode = true;
  signedIn = false;
  /** A wrong password answers `rate_limited` from this many on. */
  limit = Number.POSITIVE_INFINITY;
  failures = 0;
  /** The network is down: every call fails before it reaches the server. */
  offline = false;
  settings: Settings = {};
  readonly calls: string[] = [];

  #session(): Session {
    return { id: 'session-1', current: true, createdAt: 1, lastSeenAt: 2, expiresAt: 3 };
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    this.calls.push(`${method} ${url.pathname}`);
    if (this.offline) throw new TypeError('Failed to fetch');
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, string>) : {};
    const problem = (code: ErrorCode, extra: Partial<Problem> = {}) =>
      json(ERROR_STATUS[code], problemOf(code, extra), 'application/problem+json');
    switch (`${method} ${url.pathname}`) {
      case 'GET /api/auth/setup':
        return json(200, {
          needsSetup: this.password === null,
          needsCode: this.password === null && this.setupCode !== null && this.tellsCode,
        } satisfies SetupStatus);
      case 'POST /api/auth/setup':
        if (this.password !== null) return problem('setup_already_done');
        if (this.setupCode !== null && body.code !== this.setupCode) {
          return problem('invalid_setup_code');
        }
        this.password = body.password ?? '';
        this.signedIn = true;
        return json(200, this.#session());
      case 'POST /api/auth/login':
        if (this.password === null) return problem('setup_required');
        if (this.failures >= this.limit) return problem('rate_limited', { retryAfterMs: 30_000 });
        if (body.password !== this.password) {
          this.failures += 1;
          return problem('invalid_credentials');
        }
        this.signedIn = true;
        return json(200, this.#session());
      case 'GET /api/auth/session':
        return this.signedIn ? json(200, this.#session()) : problem('unauthenticated');
      case 'POST /api/auth/logout':
        this.signedIn = false;
        return new Response(null, { status: 204 });
      case 'GET /api/settings':
        if (!this.signedIn) return problem('unauthenticated');
        return json(200, { revision: 1, settings: this.settings } satisfies SettingsDocument);
      default:
        return problem('not_found');
    }
  };
}

// MARK: The app

/** The app on a memory router at `path`, over `server`, with `features`. */
export function renderApp(options: {
  readonly server: FakeServer;
  readonly path?: string;
  readonly features?: readonly Feature[];
  readonly timers?: FakeTimers;
  readonly catalogs?: CatalogLoader;
  readonly extensions?: AppExtensions;
}): Rendered & {
  readonly router: ReturnType<typeof createMemoryRouter>;
  readonly services: Services;
} {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let router: ReturnType<typeof createMemoryRouter> | null = null;
  const api = new ApiClient({
    fetch: options.server.fetch,
    onUnauthenticated: () => {
      const path = router?.state.location.pathname;
      if (path !== '/login' && path !== '/setup') void router?.navigate('/login');
    },
  });
  const services: Services = {
    api,
    queryClient,
    socket: {
      url: 'ws://localhost/api/ws?v=1',
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      timer: (options.timers ?? new FakeTimers()).timer,
      random: () => 0,
    },
    ...(options.extensions === undefined ? {} : { extensions: options.extensions }),
  };
  router = createMemoryRouter(appRoutes(services, options.features ?? []), {
    initialEntries: [options.path ?? '/'],
  });
  const rendered = render(
    <App
      services={services}
      router={router}
      {...(options.catalogs === undefined ? {} : { catalogs: options.catalogs })}
    />,
  );
  return { ...rendered, router, services };
}

/**
 * Stands in for `matchMedia`: the viewport `width` wide, the system's scheme dark or not, and a
 * mouse (`fine`) or a finger (`coarse`) for a pointer.
 */
export function viewport(width: number, dark = true, pointer: 'fine' | 'coarse' = 'fine'): void {
  const matches = (query: string): boolean => {
    const min = /min-width:\s*(\d+)px/.exec(query);
    if (min !== null) return width >= Number(min[1]);
    if (query.includes('prefers-color-scheme: dark')) return dark;
    if (query.includes('pointer: coarse')) return pointer === 'coarse';
    return false;
  };
  Object.assign(globalThis, {
    matchMedia: (query: string) => ({
      matches: matches(query),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}
