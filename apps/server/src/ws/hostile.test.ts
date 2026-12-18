// A message the hub fails on (a bug in a handler, or an extension's) costs its own socket and
// nothing else (F6 of the 2026-11-28 review): the socket closes with 1011, the failure is logged,
// and every other socket goes on as before.
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryMarketBus } from '../contracts/testing/market-bus.ts';
import { CLOSE_INTERNAL_ERROR, type ClientSocket, createWsHub, type WsExtension } from './hub.ts';

function memorySocket() {
  const frames: string[] = [];
  let onMessage: (raw: string) => void = () => {};
  let closedWith: number | undefined;
  const socket: ClientSocket = {
    readyState: WebSocket.OPEN,
    bufferedAmount: 0,
    send: (data) => frames.push(data),
    close: (code) => {
      closedWith = code;
    },
    terminate: () => {},
    onMessage: (listener) => {
      onMessage = listener;
    },
    onClose: () => {},
    onError: () => {},
  };
  return Object.assign(socket, {
    sent: () => frames.map((frame) => JSON.parse(frame) as { type: string }),
    closedWith: () => closedWith,
    receive: (message: object) => onMessage(JSON.stringify(message)),
  });
}

describe('a message the hub fails on', () => {
  it('closes its own socket with 1011, logs it, and leaves every other socket be', () => {
    const logger = new RecordingLogger();
    const closed: unknown[] = [];
    const extension: WsExtension = {
      handle: (_client, message) => {
        if ((message as { type?: unknown }).type === 'boom') throw new Error('handler bug');
        return false;
      },
      allows: () => true,
      closed: (client) => closed.push(client),
    };
    const hub = createWsHub({
      marketBus: new MemoryMarketBus(),
      clock: new ManualClock(1_000),
      logger,
      extension,
    });
    const failing = memorySocket();
    const other = memorySocket();
    hub.connect(failing, { key: 'a', address: '10.0.0.1' });
    hub.connect(other, { key: 'b', address: '10.0.0.2' });

    expect(() => failing.receive({ type: 'boom' })).not.toThrow();
    expect(failing.closedWith()).toBe(CLOSE_INTERNAL_ERROR);
    expect(closed).toHaveLength(1);
    expect(hub.clientCount).toBe(1);
    expect(logger.entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: 'A WebSocket message failed; closing its socket',
        fields: expect.objectContaining({ key: 'a', err: 'handler bug' }),
      }),
    );
    // Nothing more is read from the closed socket; the other one is answered as before.
    failing.receive({ type: 'ping', nonce: 'late' });
    expect(failing.sent()).toEqual([]);
    other.receive({ type: 'ping', nonce: 'n1' });
    expect(other.sent()).toEqual([{ type: 'pong', nonce: 'n1', serverTime: 1_000 }]);
    expect(other.closedWith()).toBeUndefined();
  });
});
