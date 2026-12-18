// The socket route counts the per-address socket limit by `addressKey(request.ip)`: the address as
// it is by default (the personal server's sockets, unchanged), or the key a caller passes (the
// online site's one per network).
import { WS_PATH, WS_PROTOCOL_VERSION } from '@md/protocol/ws';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryMarketBus } from '../contracts/testing/market-bus.ts';
import { buildShell } from '../http/shell.ts';
import { createWsHub } from './hub.ts';
import { createWsRoutes, type WsRouteOptions } from './routes.ts';

const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

/** A shell with the socket route alone, one socket an address, listening on a free port. */
async function serve(options: WsRouteOptions = {}): Promise<string> {
  const clock = new ManualClock(1_000);
  const logger = new RecordingLogger();
  const hub = createWsHub({
    marketBus: new MemoryMarketBus(),
    clock,
    logger,
    limits: { maxSocketsPerAddress: 1 },
  });
  const app = await buildShell({
    deps: { config: { trustProxy: false }, clock, logger },
    modules: [createWsRoutes(hub, options)],
  });
  apps.push(app);
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  return new URL(address).host;
}

/** Opens a socket to `host`: whether the server let it in. */
function opens(host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://${host}${WS_PATH}?v=${WS_PROTOCOL_VERSION}`, {
      headers: { origin: `http://${host}` },
    });
    socket.once('open', () => resolve(true));
    socket.once('unexpected-response', () => resolve(false));
    socket.once('error', () => resolve(false));
  });
}

describe('the socket limit per address', () => {
  it('counts the address itself by default', async () => {
    const host = await serve();
    expect(await opens(host)).toBe(true);
    expect(await opens(host)).toBe(false);
  });

  it('counts the key a caller passes in its place', async () => {
    let next = 0;
    const host = await serve({
      addressKey: () => {
        next += 1;
        return `network ${next}`;
      },
    });
    expect(await opens(host)).toBe(true);
    expect(await opens(host)).toBe(true);
  });
});
