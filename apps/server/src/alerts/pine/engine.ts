// The server's Pine engine: the PineTS adapter in a child process under Node's permission model
// (`@md/pine-bridge/node`), with `request.security` data from the candle service (P-10's
// `KlineSecurityDataProvider` rules) and `import`ed libraries from the saved scripts (DegenView's
// `LibraryRegistry`), both answered here, in the server, over the child's IPC channel.

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type CandleFetcher,
  createLibrarySource,
  createSecurityDataSource,
} from '@md/pine-bridge/data';
import { type ChildPineEngine, createChildPineEngine } from '@md/pine-bridge/node';
import { MAX_CANDLE_LIMIT } from '@md/protocol/market';
import type { Clock } from '../../contracts/clock.ts';
import type { Logger } from '../../contracts/logger.ts';
import type { CandleService } from '../../contracts/market.ts';
import type { ScriptRepository } from '../../contracts/repositories/scripts.ts';

/**
 * `request.security` candles through the candle service, on the alerts lane: the newest `limit`,
 * or a range. A request asks for at most `MAX_CANDLE_LIMIT` candles (the newest kept), so an
 * intrabar series reaches back 5,000 base candles rather than DegenView's 60,000. A failure is no
 * data, which a script reads as `na`.
 */
export function securityCandles(candles: CandleService): CandleFetcher {
  return {
    async fetchLatest(request) {
      const result = await candles.candles(
        {
          source: request.source,
          symbol: request.symbol,
          timeframe: request.timeframe,
          limit: Math.min(Math.max(1, request.limit), MAX_CANDLE_LIMIT),
        },
        { lane: 'alerts' },
      );
      return result.ok ? result.value.candles : null;
    },
    async fetchRange(request) {
      const result = await candles.candles(
        {
          source: request.source,
          symbol: request.symbol,
          timeframe: request.timeframe,
          from: request.startMs,
          to: request.endMs,
          limit: Math.min(Math.max(1, request.limit), MAX_CANDLE_LIMIT),
        },
        { lane: 'alerts' },
      );
      return result.ok ? result.value.candles : null;
    },
  };
}

const BUNDLED_CHILD_FILENAME = 'pine-child.mjs';

/**
 * Resolves the bundled `pine-child.mjs` beside `moduleUrl` when the server runs from its esbuild
 * bundle (`server.mjs`), limiting `--allow-fs-read` to that directory alone. Returns `undefined`
 * when running unbundled from sources so `@md/pine-bridge/node` uses its source `child.ts`.
 */
export function resolveBundledPineChild(moduleUrl: string = import.meta.url):
  | {
      readonly entry: string;
      readonly allowFsRead: readonly string[];
    }
  | undefined {
  const dir = dirname(fileURLToPath(moduleUrl));
  const entry = join(dir, BUNDLED_CHILD_FILENAME);
  if (!existsSync(entry)) return undefined;
  return { entry, allowFsRead: [dir] };
}

export interface ServerPineEngineOptions {
  readonly candles: CandleService;
  readonly scripts: Pick<ScriptRepository, 'list'>;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Override the child entry path (defaults to the sibling `pine-child.mjs` when bundled). */
  readonly childEntry?: string;
  /** Override the child's `--allow-fs-read` paths (defaults to the child entry's directory when bundled). */
  readonly allowFsRead?: readonly string[];
}

/**
 * Forks the Pine engine's child process, which reads its own code and nothing else, and can neither
 * write a file nor start a process; one that stops answering is killed and forked again. Runs are
 * not coalesced: an alert must see every run it asks for, and the runner never asks for two at
 * once.
 */
export function createServerPineEngine(options: ServerPineEngineOptions): ChildPineEngine {
  const log = options.logger.child({ module: 'pine-engine' });
  const bundled = options.childEntry === undefined ? resolveBundledPineChild() : undefined;
  const entry = options.childEntry ?? bundled?.entry;
  const allowFsRead =
    options.allowFsRead ??
    (options.childEntry !== undefined ? [dirname(options.childEntry)] : bundled?.allowFsRead);

  return createChildPineEngine({
    ...(entry === undefined ? {} : { entry }),
    ...(allowFsRead === undefined ? {} : { allowFsRead }),
    coalesceMs: 0,
    security: createSecurityDataSource(securityCandles(options.candles), {
      nowMs: () => options.clock.now(),
      onError: (error, request) =>
        log.warn(
          { symbol: request.symbol, err: error instanceof Error ? error.message : String(error) },
          'request.security candles failed',
        ),
    }),
    libraries: createLibrarySource(
      { list: () => options.scripts.list() },
      {
        onError: (error, path) =>
          log.warn(
            { path, err: error instanceof Error ? error.message : String(error) },
            'Pine library lookup failed',
          ),
      },
    ),
  });
}
