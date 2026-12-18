// SQLite schema and persistence layer for `cache/candles.sqlite`.
// Stores base candles in a `WITHOUT ROWID` table clustered on `(source, symbol, base_tf, open_time)`
// alongside per-series metadata (oldest complete open time, history exhaustion, last refresh).
import { nextBucketStartMs } from '@md/core/market/bucket';
import {
  type Candle,
  type EpochMs,
  type SourceId,
  type Timeframe,
  UNCONFIRMED_CLOSE_TIME,
} from '@md/protocol/base';
import type { Database, Migration, SqlRow } from '../../db/index.ts';

/** Migrations for `cache/candles.sqlite`, passed to `openCandleCache`. */
export const CANDLE_MIGRATIONS: readonly Migration[] = Object.freeze([
  {
    version: 1,
    up(database: Database): void {
      database.exec(`
        CREATE TABLE candle (
          source TEXT NOT NULL,
          symbol TEXT NOT NULL,
          base_tf TEXT NOT NULL,
          open_time INTEGER NOT NULL,
          close_time INTEGER NOT NULL,
          open REAL NOT NULL,
          high REAL NOT NULL,
          low REAL NOT NULL,
          close REAL NOT NULL,
          volume REAL NOT NULL,
          PRIMARY KEY (source, symbol, base_tf, open_time)
        ) WITHOUT ROWID, STRICT;

        CREATE TABLE candle_series (
          source TEXT NOT NULL,
          symbol TEXT NOT NULL,
          base_tf TEXT NOT NULL,
          oldest_complete_open_time INTEGER,
          newest_open_time INTEGER,
          history_exhausted INTEGER NOT NULL DEFAULT 0,
          last_refresh_at INTEGER NOT NULL,
          requested_count INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (source, symbol, base_tf)
        ) WITHOUT ROWID, STRICT;
      `);
    },
  },
]);

/** Persisted metadata for one base series `(source, symbol, baseTf)`. */
export interface SeriesMeta {
  readonly source: SourceId;
  readonly symbol: string;
  readonly baseTf: Timeframe;
  readonly oldestCompleteOpenTime: EpochMs | null;
  readonly newestOpenTime: EpochMs | null;
  readonly historyExhausted: boolean;
  readonly lastRefreshAt: EpochMs;
  readonly requestedCount: number;
}

export interface SeriesMetaUpdate {
  readonly lastRefreshAt?: EpochMs;
  readonly historyExhausted?: boolean;
  readonly requestedCount?: number;
}

function rowToCandle(row: SqlRow): Candle {
  return {
    openTime: Number(row.open_time),
    closeTime: Number(row.close_time),
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: Number(row.volume),
  };
}

function rowToSeriesMeta(row: SqlRow): SeriesMeta {
  return {
    source: String(row.source) as SourceId,
    symbol: String(row.symbol),
    baseTf: String(row.base_tf) as Timeframe,
    oldestCompleteOpenTime:
      row.oldest_complete_open_time === null || row.oldest_complete_open_time === undefined
        ? null
        : Number(row.oldest_complete_open_time),
    newestOpenTime:
      row.newest_open_time === null || row.newest_open_time === undefined
        ? null
        : Number(row.newest_open_time),
    historyExhausted: Number(row.history_exhausted) !== 0,
    lastRefreshAt: Number(row.last_refresh_at),
    requestedCount: Number(row.requested_count),
  };
}

const SQL_SELECT_META = `
  SELECT source, symbol, base_tf, oldest_complete_open_time, newest_open_time,
         history_exhausted, last_refresh_at, requested_count
  FROM candle_series
  WHERE source = ? AND symbol = ? AND base_tf = ?
`;

const SQL_SELECT_NEWEST = `
  SELECT open_time, close_time, open, high, low, close, volume
  FROM candle
  WHERE source = ? AND symbol = ? AND base_tf = ?
  ORDER BY open_time DESC
  LIMIT ?
`;

const SQL_SELECT_BEFORE = `
  SELECT open_time, close_time, open, high, low, close, volume
  FROM candle
  WHERE source = ? AND symbol = ? AND base_tf = ? AND open_time < ?
  ORDER BY open_time DESC
  LIMIT ?
`;

const SQL_SELECT_RANGE = `
  SELECT open_time, close_time, open, high, low, close, volume
  FROM candle
  WHERE source = ? AND symbol = ? AND base_tf = ? AND open_time >= ? AND open_time < ?
  ORDER BY open_time DESC
  LIMIT ?
`;

const SQL_HAS_OLDER = `
  SELECT 1 AS found
  FROM candle
  WHERE source = ? AND symbol = ? AND base_tf = ? AND open_time < ?
  LIMIT 1
`;

const SQL_COUNT_SERIES = `
  SELECT COUNT(*) AS count
  FROM candle
  WHERE source = ? AND symbol = ? AND base_tf = ?
`;

const SQL_BOUNDS_SERIES = `
  SELECT MIN(open_time) AS oldest, MAX(open_time) AS newest, COUNT(*) AS count
  FROM candle
  WHERE source = ? AND symbol = ? AND base_tf = ?
`;

const SQL_UPSERT_CANDLE = `
  INSERT INTO candle (source, symbol, base_tf, open_time, close_time, open, high, low, close, volume)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (source, symbol, base_tf, open_time) DO UPDATE SET
    close_time = excluded.close_time,
    open = excluded.open,
    high = excluded.high,
    low = excluded.low,
    close = excluded.close,
    volume = excluded.volume
`;

const SQL_UPSERT_SERIES = `
  INSERT INTO candle_series (
    source, symbol, base_tf, oldest_complete_open_time, newest_open_time,
    history_exhausted, last_refresh_at, requested_count
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (source, symbol, base_tf) DO UPDATE SET
    oldest_complete_open_time = excluded.oldest_complete_open_time,
    newest_open_time = excluded.newest_open_time,
    history_exhausted = excluded.history_exhausted,
    last_refresh_at = excluded.last_refresh_at,
    requested_count = excluded.requested_count
`;

const SQL_DELETE_SERIES_CANDLES = `
  DELETE FROM candle
  WHERE source = ? AND symbol = ? AND base_tf = ?
`;

const SQL_PRUNE_OLDEST = `
  DELETE FROM candle
  WHERE source = ? AND symbol = ? AND base_tf = ?
    AND open_time < (
      SELECT open_time
      FROM candle
      WHERE source = ? AND symbol = ? AND base_tf = ?
      ORDER BY open_time DESC
      LIMIT 1 OFFSET ?
    )
`;

const SQL_SELECT_STALE_UNCONFIRMED = `
  SELECT open_time
  FROM candle
  WHERE source = ? AND symbol = ? AND base_tf = ?
    AND close_time = ?
    AND open_time < ?
`;

const SQL_UPDATE_CLOSE_TIME = `
  UPDATE candle
  SET close_time = ?
  WHERE source = ? AND symbol = ? AND base_tf = ? AND open_time = ?
`;

/** Synchronous SQLite store over `cache/candles.sqlite` for base candles and series metadata. */
export class CandleSqliteStore {
  readonly #db: Database;

  constructor(database: Database) {
    this.#db = database;
  }

  getSeriesMeta(source: SourceId, symbol: string, baseTf: Timeframe): SeriesMeta | undefined {
    const row = this.#db.get(SQL_SELECT_META, source, symbol, baseTf);
    return row === undefined ? undefined : rowToSeriesMeta(row);
  }

  /** Newest `limit` base candles for `(source, symbol, baseTf)`, ascending by open time. */
  getNewest(source: SourceId, symbol: string, baseTf: Timeframe, limit: number): Candle[] {
    if (limit <= 0) return [];
    const rows = this.#db.all(SQL_SELECT_NEWEST, source, symbol, baseTf, limit);
    rows.reverse();
    return rows.map(rowToCandle);
  }

  /** Newest `limit` base candles opening strictly before `beforeMs`, ascending by open time. */
  getBefore(
    source: SourceId,
    symbol: string,
    baseTf: Timeframe,
    beforeMs: EpochMs,
    limit: number,
  ): Candle[] {
    if (limit <= 0) return [];
    const rows = this.#db.all(SQL_SELECT_BEFORE, source, symbol, baseTf, beforeMs, limit);
    rows.reverse();
    return rows.map(rowToCandle);
  }

  /** Newest `limit` base candles opening in `[fromMs, toMs)`, ascending by open time. */
  getRange(
    source: SourceId,
    symbol: string,
    baseTf: Timeframe,
    fromMs: EpochMs,
    toMs: EpochMs,
    limit: number,
  ): Candle[] {
    if (limit <= 0 || toMs <= fromMs) return [];
    const rows = this.#db.all(SQL_SELECT_RANGE, source, symbol, baseTf, fromMs, toMs, limit);
    rows.reverse();
    return rows.map(rowToCandle);
  }

  /** Whether SQLite holds at least one base candle strictly older than `beforeMs`. */
  hasOlderThan(source: SourceId, symbol: string, baseTf: Timeframe, beforeMs: EpochMs): boolean {
    return this.#db.get(SQL_HAS_OLDER, source, symbol, baseTf, beforeMs) !== undefined;
  }

  /** Total stored base candles for `(source, symbol, baseTf)`. */
  countSeries(source: SourceId, symbol: string, baseTf: Timeframe): number {
    const row = this.#db.get(SQL_COUNT_SERIES, source, symbol, baseTf);
    return Number(row?.count ?? 0);
  }

  /**
   * Upserts `candles` into `(source, symbol, baseTf)`, caps total stored candles at `maxCandles`
   * (dropping the oldest rows), finalizes any non-newest unconfirmed candle close time, and updates
   * series metadata atomically.
   */
  upsertCandles(
    source: SourceId,
    symbol: string,
    baseTf: Timeframe,
    candles: readonly Candle[],
    update: SeriesMetaUpdate,
    maxCandles: number,
  ): SeriesMeta {
    return this.#db.transaction(() => {
      const existing = this.getSeriesMeta(source, symbol, baseTf);
      for (const candle of candles) {
        this.#db.run(
          SQL_UPSERT_CANDLE,
          source,
          symbol,
          baseTf,
          candle.openTime,
          candle.closeTime,
          candle.open,
          candle.high,
          candle.low,
          candle.close,
          candle.volume,
        );
      }

      this.#pruneIfNeeded(source, symbol, baseTf, maxCandles);
      const bounds = this.#bounds(source, symbol, baseTf);
      this.#finalizeNonNewestUnconfirmed(source, symbol, baseTf, bounds.newest);

      const next: SeriesMeta = {
        source,
        symbol,
        baseTf,
        oldestCompleteOpenTime: bounds.oldest,
        newestOpenTime: bounds.newest,
        historyExhausted: update.historyExhausted ?? existing?.historyExhausted ?? false,
        lastRefreshAt: update.lastRefreshAt ?? existing?.lastRefreshAt ?? 0,
        requestedCount: Math.max(update.requestedCount ?? 0, existing?.requestedCount ?? 0),
      };
      this.#writeMeta(next);
      return next;
    });
  }

  /**
   * Replaces all candles of `(source, symbol, baseTf)` with a fresh contiguous batch (used when a
   * whole refresh is disjoint from stale cached data so no hidden gap stays in SQLite).
   */
  replaceSeries(
    source: SourceId,
    symbol: string,
    baseTf: Timeframe,
    candles: readonly Candle[],
    meta: {
      readonly lastRefreshAt: EpochMs;
      readonly historyExhausted: boolean;
      readonly requestedCount: number;
    },
    maxCandles: number,
  ): SeriesMeta {
    return this.#db.transaction(() => {
      this.#db.run(SQL_DELETE_SERIES_CANDLES, source, symbol, baseTf);
      const start = candles.length > maxCandles ? candles.length - maxCandles : 0;
      for (let i = start; i < candles.length; i += 1) {
        const candle = candles[i];
        if (candle === undefined) continue;
        this.#db.run(
          SQL_UPSERT_CANDLE,
          source,
          symbol,
          baseTf,
          candle.openTime,
          candle.closeTime,
          candle.open,
          candle.high,
          candle.low,
          candle.close,
          candle.volume,
        );
      }
      const bounds = this.#bounds(source, symbol, baseTf);
      this.#finalizeNonNewestUnconfirmed(source, symbol, baseTf, bounds.newest);

      const next: SeriesMeta = {
        source,
        symbol,
        baseTf,
        oldestCompleteOpenTime: bounds.oldest,
        newestOpenTime: bounds.newest,
        historyExhausted: meta.historyExhausted,
        lastRefreshAt: meta.lastRefreshAt,
        requestedCount: meta.requestedCount,
      };
      this.#writeMeta(next);
      return next;
    });
  }

  /** Marks `history_exhausted = 1` for `(source, symbol, baseTf)` without altering candles. */
  markHistoryExhausted(
    source: SourceId,
    symbol: string,
    baseTf: Timeframe,
    nowMs: EpochMs,
  ): SeriesMeta {
    return this.#db.transaction(() => {
      const existing = this.getSeriesMeta(source, symbol, baseTf);
      const bounds = this.#bounds(source, symbol, baseTf);
      const next: SeriesMeta = {
        source,
        symbol,
        baseTf,
        oldestCompleteOpenTime: bounds.oldest,
        newestOpenTime: bounds.newest,
        historyExhausted: true,
        lastRefreshAt: existing?.lastRefreshAt ?? nowMs,
        requestedCount: existing?.requestedCount ?? 0,
      };
      this.#writeMeta(next);
      return next;
    });
  }

  /** Removes every cached candle and metadata row. */
  clear(): void {
    this.#db.transaction(() => {
      this.#db.exec('DELETE FROM candle; DELETE FROM candle_series;');
    });
  }

  #bounds(
    source: SourceId,
    symbol: string,
    baseTf: Timeframe,
  ): { readonly oldest: EpochMs | null; readonly newest: EpochMs | null; readonly count: number } {
    const row = this.#db.get(SQL_BOUNDS_SERIES, source, symbol, baseTf);
    const count = Number(row?.count ?? 0);
    if (count === 0 || row === undefined) {
      return { oldest: null, newest: null, count: 0 };
    }
    return {
      oldest: row.oldest === null ? null : Number(row.oldest),
      newest: row.newest === null ? null : Number(row.newest),
      count,
    };
  }

  #pruneIfNeeded(source: SourceId, symbol: string, baseTf: Timeframe, maxCandles: number): void {
    if (maxCandles <= 0) {
      this.#db.run(SQL_DELETE_SERIES_CANDLES, source, symbol, baseTf);
      return;
    }
    const count = this.countSeries(source, symbol, baseTf);
    if (count <= maxCandles) return;
    this.#db.run(SQL_PRUNE_OLDEST, source, symbol, baseTf, source, symbol, baseTf, maxCandles - 1);
  }

  #finalizeNonNewestUnconfirmed(
    source: SourceId,
    symbol: string,
    baseTf: Timeframe,
    newestOpenTime: EpochMs | null,
  ): void {
    if (newestOpenTime === null) return;
    const stale = this.#db.all(
      SQL_SELECT_STALE_UNCONFIRMED,
      source,
      symbol,
      baseTf,
      UNCONFIRMED_CLOSE_TIME,
      newestOpenTime,
    );
    for (const row of stale) {
      const openTime = Number(row.open_time);
      const closeTime = Math.max(openTime, nextBucketStartMs(baseTf, openTime) - 1);
      this.#db.run(SQL_UPDATE_CLOSE_TIME, closeTime, source, symbol, baseTf, openTime);
    }
  }

  #writeMeta(meta: SeriesMeta): void {
    this.#db.run(
      SQL_UPSERT_SERIES,
      meta.source,
      meta.symbol,
      meta.baseTf,
      meta.oldestCompleteOpenTime,
      meta.newestOpenTime,
      meta.historyExhausted ? 1 : 0,
      meta.lastRefreshAt,
      meta.requestedCount,
    );
  }
}
