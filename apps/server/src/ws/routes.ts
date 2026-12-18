// Fastify WebSocket route module for `/api/ws` (`@md/protocol/ws`): enforces S-02 Origin checks,
// the caller's authenticator (cookie sessions on the personal server; none online, where a socket
// belongs to its address) and the socket limits before upgrading, bounds a frame's size (S7),
// checks `WS_PROTOCOL_VERSION`, and attaches sockets to `WsHub`.
import type { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import fastifyWebsocket from '@fastify/websocket';
import { WS_CLOSE, WS_PATH, WS_PROTOCOL_VERSION } from '@md/protocol/ws';
import type { FastifyInstance } from 'fastify';
import type { Lease, MarketBus } from '../contracts/market.ts';
import { createOriginMismatchProblem, httpProblem, sendProblem } from '../http/problem.ts';
import type { BoundRoute, RouteModule, ShellDeps, ShellModule } from '../http/route.ts';
import { checkOrigin, isSocketEncrypted, isWebSocketUpgrade } from '../http/security.ts';
import type { StreamManager } from '../market/stream/manager.ts';
import { adaptWebSocket, createWsHub, type SocketIdentity, type WsHub } from './hub.ts';

declare module '../http/route.ts' {
  interface AppDeps {
    readonly marketBus?: MarketBus;
    readonly streams?: StreamManager;
    readonly ws?: WsHub;
  }
}

/**
 * The largest frame a browser may send (S7): above it the socket closes with 1009. The largest
 * valid message, a quote subscription of `MAX_QUOTE_MARKETS` markets with the longest symbols,
 * stays under it.
 */
export const DEFAULT_WS_MAX_PAYLOAD = 262_144;

export interface WsRouteOptions {
  /** The largest inbound frame in bytes. Default `DEFAULT_WS_MAX_PAYLOAD`. */
  readonly maxPayload?: number;
  /**
   * What the per-address socket limit counts a request's address (`request.ip`) as: the address
   * itself by default; the online site passes its limit key, one per network.
   */
  readonly addressKey?: (address: string) => string;
}

const asItIs = (address: string): string => address;

const NOOP_LEASE: Lease = { release: () => {} };
const IDLE_MARKET_BUS: MarketBus = {
  bars: () => NOOP_LEASE,
  quotes: () => NOOP_LEASE,
};

function readProtocolVersion(rawUrl: string): string | null {
  try {
    return new URL(rawUrl, 'http://localhost').searchParams.get('v');
  } catch {
    return null;
  }
}

function bindWsRoute(resolveHub: () => WsHub, options: WsRouteOptions): BoundRoute {
  return {
    route: {
      method: 'GET',
      path: '/ws',
      response: null,
      auth: true,
    },
    register(app: FastifyInstance, deps: ShellDeps): void {
      const hub = resolveHub();
      const identities = new WeakMap<IncomingMessage, SocketIdentity>();
      const addressKey = options.addressKey ?? asItIs;

      if (!app.hasDecorator('websocketServer')) {
        app.register(fastifyWebsocket, {
          options: { maxPayload: options.maxPayload ?? DEFAULT_WS_MAX_PAYLOAD },
          preClose(done) {
            hub.closeAll();
            const server = this.websocketServer;
            for (const client of server.clients) {
              client.terminate();
            }
            server.close(() => done());
          },
        });
        // `buildApp`'s root `onRequest` hook rejects foreign-Origin upgrades before
        // `@fastify/websocket`'s `onRequest` sets `request.ws = true`, so ensure rejected
        // upgrade sockets are always closed once the error response has been sent.
        app.addHook('onResponse', (request, reply, done) => {
          if (
            isWebSocketUpgrade(request.headers) &&
            reply.statusCode >= 400 &&
            request.raw.socket instanceof Socket
          ) {
            request.raw.socket.end();
          }
          done();
        });
      } else {
        app.addHook('onClose', async () => {
          hub.closeAll();
        });
      }

      app.register(async (wsApp) => {
        wsApp.get(
          WS_PATH,
          {
            websocket: true,
            preHandler: async (request, reply) => {
              // Verify same-origin using S-02's helpers even if reached without Upgrade header.
              const originOk = checkOrigin(
                request.headers,
                isSocketEncrypted(request),
                deps.config.trustProxy,
              );
              if (!originOk) {
                return sendProblem(reply, createOriginMismatchProblem(WS_PATH));
              }

              const address = addressKey(request.ip);
              const authenticator = deps.authenticate;
              if (authenticator === undefined) {
                identities.set(request.raw, { key: address, address });
              } else {
                const session = authenticator.session(request, reply);
                if (session === undefined) {
                  throw httpProblem('unauthenticated', { instance: WS_PATH });
                }
                identities.set(request.raw, {
                  key: session.id,
                  address,
                  expiresAt: session.expiresAt,
                  renew: () => authenticator.expiresAt(session),
                });
              }

              if (!hub.admits(address)) {
                throw httpProblem('rate_limited', {
                  instance: WS_PATH,
                  detail: 'Too many open connections. Close a tab and try again.',
                });
              }
            },
          },
          (socket, request) => {
            const requestedVersion = readProtocolVersion(request.url);
            if (requestedVersion !== null && requestedVersion !== String(WS_PROTOCOL_VERSION)) {
              socket.close(WS_CLOSE.versionMismatch, 'Protocol version mismatch');
              return;
            }

            const identity = identities.get(request.raw);
            if (identity === undefined) {
              socket.close(WS_CLOSE.unauthenticated, 'Unauthenticated');
              return;
            }

            hub.connect(adaptWebSocket(socket), identity);
          },
        );
      });
    },
  };
}

/** Builds a standalone route module bound to a specific `WsHub`. */
export function createWsRoutes(hub: WsHub, options: WsRouteOptions = {}): ShellModule {
  return () => [bindWsRoute(() => hub, options)];
}

/** Route module registered in `ROUTE_MODULES` (`apps/server/src/http/modules.ts`). */
export const wsRoutes: RouteModule = (deps) => [
  bindWsRoute(() => {
    if (deps.ws !== undefined) return deps.ws;
    return createWsHub({
      marketBus: deps.marketBus ?? deps.streams ?? IDLE_MARKET_BUS,
      streams: deps.streams,
      clock: deps.clock,
      logger: deps.logger,
    });
  }, {}),
];
