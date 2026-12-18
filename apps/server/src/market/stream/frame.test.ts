// An upstream frame the session's reader fails on is dropped, never the process (F6 of the
// 2026-11-28 review): the failure goes to `onError` (or the log without one), the socket stays
// open, and the next frame is read as usual.
import type { StreamFrame } from '@md/providers/provider';
import { describe, expect, it } from 'vitest';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { UpstreamSession, type UpstreamSocket } from './socket.ts';

/** One upstream socket the test opens and speaks through. */
function oneSocket() {
  let open: () => void = () => {};
  let message: (frame: StreamFrame) => void = () => {};
  const state = { closed: false };
  const socket: UpstreamSocket = {
    send: () => {},
    ping: () => {},
    close: () => {
      state.closed = true;
    },
    onOpen: (listener) => {
      open = listener;
    },
    onMessage: (listener) => {
      message = listener;
    },
    onPong: () => {},
    onClose: () => {},
    onError: () => {},
  };
  return { socket, state, open: () => open(), frame: (frame: StreamFrame) => message(frame) };
}

function session(onError: ((error: unknown) => void) | undefined, logger?: RecordingLogger) {
  const upstream = oneSocket();
  const read: StreamFrame[] = [];
  const running = new UpstreamSession({
    url: 'wss://exchange.example/ws',
    subscribeFrames: [],
    keepalive: { kind: 'none' },
    maxSilenceMs: 60_000,
    clock: new ManualClock(1_000),
    socketFactory: () => upstream.socket,
    ...(logger === undefined ? {} : { logger }),
    ...(onError === undefined ? {} : { onError }),
    onFrame: (frame) => {
      if (frame === 'bad') throw new Error('parser bug');
      read.push(frame);
      return true;
    },
  });
  running.start();
  upstream.open();
  return { upstream, read, running };
}

describe('an upstream frame the reader fails on', () => {
  it('is dropped and said to onError, and the next frame is read on the same socket', () => {
    const errors: unknown[] = [];
    const { upstream, read, running } = session((error) => errors.push(error));
    expect(() => upstream.frame('bad')).not.toThrow();
    upstream.frame('good');
    expect(read).toEqual(['good']);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain('parser bug');
    expect(upstream.state.closed).toBe(false);
    expect(running.isConnected).toBe(true);
    running.stop();
  });

  it('is logged when the session has no onError', () => {
    const logger = new RecordingLogger();
    const { upstream, read, running } = session(undefined, logger);
    upstream.frame('bad');
    upstream.frame('good');
    expect(read).toEqual(['good']);
    expect(logger.entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: 'Dropped an upstream frame',
        fields: expect.objectContaining({ url: 'wss://exchange.example/ws' }),
      }),
    );
    running.stop();
  });
});
