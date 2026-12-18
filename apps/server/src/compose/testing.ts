// Test helpers for a composed server listening on a local port: a signed-in session, requests that
// carry it, and a browser socket that records what the server sends.
import { SESSION_COOKIE } from '@md/protocol/auth';
import { ServerMessage, WS_PATH, WS_PROTOCOL_VERSION } from '@md/protocol/ws';
import type { FastifyInstance } from 'fastify';
import { WebSocket } from 'ws';

/** A session made by first-run setup, and the headers a same-origin browser sends with it. */
export interface Browser {
  readonly sessionId: string;
  readonly headers: Readonly<Record<string, string>>;
  /** `app.inject` with the session and the server's own Origin. */
  request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object): Promise<Reply>;
  /** Opens `/api/ws` with the session; resolves once the socket is open. */
  openSocket(): Promise<BrowserSocket>;
}

export interface Reply {
  readonly statusCode: number;
  json<T = unknown>(): T;
}

export interface BrowserSocket {
  /** Every message received so far, in order. */
  readonly received: readonly ServerMessage[];
  send(message: object): void;
  /** Resolves with the close code once the server closes the socket. */
  readonly closed: Promise<number>;
  close(): void;
}

/** Completes first-run setup on `app`, listening at `address`, and returns the signed-in browser. */
export async function signIn(app: FastifyInstance, address: string): Promise<Browser> {
  const host = new URL(address).host;
  const origin = `http://${host}`;
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: { host, origin },
    payload: { password: 'valid-password-123', confirmation: 'valid-password-123' },
  });
  if (setup.statusCode !== 200) throw new Error(`setup answered ${setup.statusCode}`);
  const cookie = setup.cookies.find((candidate) => candidate.name === SESSION_COOKIE);
  if (cookie === undefined) throw new Error('setup set no session cookie');
  const headers = { host, origin, cookie: `${SESSION_COOKIE}=${cookie.value}` };
  return {
    sessionId: (setup.json() as { readonly id: string }).id,
    headers,
    request: (method, url, payload) =>
      app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) }),
    openSocket: () =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://${host}${WS_PATH}?v=${WS_PROTOCOL_VERSION}`, {
          headers: { origin, cookie: headers.cookie },
        });
        const received: ServerMessage[] = [];
        const closed = new Promise<number>((resolveClose) => {
          ws.once('close', (code) => resolveClose(code));
        });
        ws.on('message', (raw) => {
          received.push(ServerMessage.parse(JSON.parse(String(raw))));
        });
        ws.once('error', reject);
        ws.once('open', () =>
          resolve({
            received,
            send: (message) => ws.send(JSON.stringify(message)),
            closed,
            close: () => ws.close(),
          }),
        );
      }),
  };
}
