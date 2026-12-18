import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import type { Logger } from '../logger.ts';
import { RecordingLogger } from './logger.ts';

describe('Logger', () => {
  it('is what a pino logger is', () => {
    const logger: Logger = pino({ level: 'silent' });
    const child: Logger = logger.child({ module: 'candles' });
    child.info('started');
    child.warn({ source: 'kraken', retryAfterMs: 6_000 }, 'rate limited');
    child.error({ err: new Error('boom') });
    expect(typeof child.fatal).toBe('function');
  });
});

describe('RecordingLogger', () => {
  it('meets Logger and keeps every line, its children’s bindings merged in', () => {
    const root = new RecordingLogger({ app: 'server' });
    const logger: Logger = root;
    logger.info('listening');
    const stream = logger.child({ module: 'stream', source: 'okx' });
    stream.warn({ attempt: 2 }, 'reconnecting');
    stream.child({ source: 'bybit' }).debug({ topics: 3 });
    expect(root.entries).toEqual([
      { level: 'info', fields: { app: 'server' }, message: 'listening' },
      {
        level: 'warn',
        fields: { app: 'server', module: 'stream', source: 'okx', attempt: 2 },
        message: 'reconnecting',
      },
      { level: 'debug', fields: { app: 'server', module: 'stream', source: 'bybit', topics: 3 } },
    ]);
  });

  it('records every level', () => {
    const logger = new RecordingLogger();
    logger.trace('t');
    logger.debug('d');
    logger.info('i');
    logger.warn('w');
    logger.error('e');
    logger.fatal('f');
    expect(logger.entries.map((entry) => entry.level)).toEqual([
      'trace',
      'debug',
      'info',
      'warn',
      'error',
      'fatal',
    ]);
  });
});
