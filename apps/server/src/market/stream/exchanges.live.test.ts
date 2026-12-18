import { setTimeout as delay } from 'node:timers/promises';
import { BINANCE_CANDLE_STREAM_SPEC } from '@md/providers/binance';
import { BINANCE_FUTURES_CANDLE_STREAM_SPEC } from '@md/providers/binance-futures';
import { BYBIT_CANDLE_STREAM_SPEC } from '@md/providers/bybit';
import { BYBIT_PERP_CANDLE_STREAM_SPEC } from '@md/providers/bybit-perp';
import { MEXC_CANDLE_STREAM_SPEC } from '@md/providers/mexc';
import { expect, it } from 'vitest';
import { createNodeWebSocketFactory } from './socket.ts';

it.skipIf(process.env.MD_LIVE_TESTS !== '1').each([
  ['Binance spot', BINANCE_CANDLE_STREAM_SPEC],
  ['Binance USDⓈ-M', BINANCE_FUTURES_CANDLE_STREAM_SPEC],
  ['Bybit spot', BYBIT_CANDLE_STREAM_SPEC],
  ['Bybit linear', BYBIT_PERP_CANDLE_STREAM_SPEC],
  ['MEXC', MEXC_CANDLE_STREAM_SPEC],
])(
  '%s removes one live kline topic on the same connection',
  async (_exchange, spec) => {
    const removed = { symbol: 'BTCUSDT', base: '1m' } as const;
    const remaining = { symbol: 'ETHUSDT', base: '1m' } as const;
    const subs = [removed, remaining];
    const socket = createNodeWebSocketFactory()(spec.url(subs));
    const initial = Promise.withResolvers<void>();
    const observed = Promise.withResolvers<void>();
    const failed = Promise.withResolvers<never>();
    const abort = new AbortController();
    const timeout = setTimeout(
      () => failed.reject(new Error('Timed out waiting for klines')),
      110_000,
    );
    const seen = new Set<string>();
    let observeAfter = Number.POSITIVE_INFINITY;
    let removedDuringObservation = 0;
    let remainingDuringObservation = 0;

    socket.onClose(() => failed.reject(new Error('Exchange closed the connection')));
    socket.onError((error) => failed.reject(error));
    socket.onOpen(() => {
      for (const frame of spec.subscribeFrames(subs)) socket.send(frame);
    });
    socket.onMessage((frame) => {
      for (const kline of spec.parse(frame, (control) => {
        if (control.kind === 'error') failed.reject(new Error(control.message));
      })) {
        if (kline.base !== '1m') continue;
        seen.add(kline.symbol);
        if (seen.has(removed.symbol) && seen.has(remaining.symbol)) initial.resolve();
        if (performance.now() < observeAfter) continue;
        if (kline.symbol === removed.symbol) removedDuringObservation += 1;
        if (kline.symbol === remaining.symbol) remainingDuringObservation += 1;
        if (remainingDuringObservation >= 2 && performance.now() >= observeAfter + 8_000) {
          observed.resolve();
        }
      }
    });

    // Some exchanges use text heartbeats, including while the post-removal observation runs.
    const keepalive = spec.keepalive;
    const heartbeat = setInterval(() => {
      try {
        if (keepalive.kind === 'text') socket.send(keepalive.frame);
      } catch (error) {
        failed.reject(error);
      }
    }, 15_000);

    try {
      await Promise.race([initial.promise, failed.promise]);
      await Promise.race([
        delay(spec.minFrameIntervalMs ?? 0, undefined, { signal: abort.signal }),
        failed.promise,
      ]);
      const frames = spec.unsubscribeFrames?.([removed]);
      expect(frames).toHaveLength(1);
      for (const frame of frames ?? []) socket.send(frame);
      // Allow a final already-in-flight kline to arrive before measuring the quiet period.
      observeAfter = performance.now() + 2_000;
      await Promise.race([observed.promise, failed.promise]);
      expect(removedDuringObservation).toBe(0);
      expect(remainingDuringObservation).toBeGreaterThanOrEqual(2);
    } finally {
      abort.abort();
      clearTimeout(timeout);
      clearInterval(heartbeat);
      socket.close();
    }
  },
  120_000,
);
