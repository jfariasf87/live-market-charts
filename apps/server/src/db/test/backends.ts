// The two implementations every contract suite runs against: the in-memory doubles of
// `contracts/testing/` and the SQLite repositories on a database in a temporary folder. Each
// can be made to hold a row this version cannot read, or to fail every write, so one suite checks
// the same refusals on both.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EntityId, MarketRef } from '@md/protocol/base';
import { onTestFinished } from 'vitest';
import type { StorageFault } from '../../contracts/store.ts';
import { MemoryAlertEventRepository } from '../../contracts/testing/alert-events.ts';
import { MemoryAuthRepository } from '../../contracts/testing/auth.ts';
import {
  MemoryAlertRepository,
  MemoryLayoutRepository,
} from '../../contracts/testing/documents.ts';
import { MemoryDrawingRepository } from '../../contracts/testing/drawings.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { MemoryPaperRepository } from '../../contracts/testing/paper.ts';
import { MemoryPortfolioRepository } from '../../contracts/testing/portfolio.ts';
import { MemoryPushRepository } from '../../contracts/testing/push.ts';
import { MemoryScriptRepository } from '../../contracts/testing/scripts.ts';
import { MemorySettingsRepository } from '../../contracts/testing/settings.ts';
import { MemoryWatchlistRepository } from '../../contracts/testing/watchlists.ts';
import { MemoryWebhookRepository } from '../../contracts/testing/webhooks.ts';
import { drawingKey } from '../drawings.ts';
import type { Database } from '../sqlite.ts';
import { type DataStore, openDataStore, type Repositories } from '../store.ts';

/** A collection made to hold a row this version cannot read. */
export type UnreadableIn =
  | {
      readonly kind:
        | 'watchlists'
        | 'flags'
        | 'layouts'
        | 'scripts'
        | 'priceAlerts'
        | 'pineAlerts'
        | 'webhooks'
        | 'portfolios'
        | 'paperAccounts'
        | 'push'
        | 'settings';
    }
  | { readonly kind: 'drawings'; readonly market: MarketRef }
  | { readonly kind: 'paperBook'; readonly accountId: EntityId }
  | { readonly kind: 'ledger' | 'history'; readonly portfolioId: EntityId };

/** How a test breaks storage. */
export interface Faults {
  /** `collection` holds a row this version cannot read (the doubles: their `unreadable` fault). */
  unreadable(collection: UnreadableIn): void;
  /** Every write fails, as on a full disk (the doubles: their `failed` fault). */
  failWrites(): void;
  /** Writes work again, and what `unreadable` planted is gone. */
  heal(): void;
}

export interface Opened {
  readonly repositories: Repositories;
  readonly faults: Faults;
}

export interface Backend {
  readonly name: 'memory' | 'sqlite';
  /** Every repository, empty; the SQLite database is closed and deleted when the test ends. */
  open(): Opened;
}

// MARK: Memory

function openMemory(): Opened {
  const alerts = new MemoryAlertRepository();
  const doubles = {
    settings: new MemorySettingsRepository(),
    auth: new MemoryAuthRepository(),
    watchlists: new MemoryWatchlistRepository(),
    layouts: new MemoryLayoutRepository(),
    drawings: new MemoryDrawingRepository(),
    scripts: new MemoryScriptRepository(),
    alerts,
    alertEvents: new MemoryAlertEventRepository(alerts),
    webhooks: new MemoryWebhookRepository(),
    push: new MemoryPushRepository(),
    paper: new MemoryPaperRepository(),
    portfolio: new MemoryPortfolioRepository(),
  };
  const faulty = [
    doubles.settings,
    doubles.auth,
    doubles.watchlists,
    doubles.layouts,
    doubles.drawings,
    doubles.scripts,
    alerts.price,
    alerts.pine,
    doubles.alertEvents,
    doubles.webhooks,
    doubles.push,
    doubles.paper,
    doubles.portfolio,
  ];
  const holder = (collection: UnreadableIn): { fault: StorageFault | undefined } => {
    switch (collection.kind) {
      case 'watchlists':
      case 'flags':
        return doubles.watchlists;
      case 'layouts':
        return doubles.layouts;
      case 'scripts':
        return doubles.scripts;
      case 'priceAlerts':
        return alerts.price;
      case 'pineAlerts':
        return alerts.pine;
      case 'webhooks':
        return doubles.webhooks;
      case 'portfolios':
      case 'ledger':
      case 'history':
        return doubles.portfolio;
      case 'paperAccounts':
      case 'paperBook':
        return doubles.paper;
      case 'push':
        return doubles.push;
      case 'settings':
        return doubles.settings;
      case 'drawings':
        return doubles.drawings;
    }
  };
  return {
    repositories: doubles,
    faults: {
      unreadable: (collection) => {
        holder(collection).fault = 'unreadable';
      },
      failWrites: () => {
        for (const double of faulty) double.fault = 'failed';
      },
      heal: () => {
        for (const double of faulty) double.fault = undefined;
      },
    },
  };
}

// MARK: SQLite

/** The payload of every planted row: not JSON, so no version can read it. */
export const UNREADABLE = 'not json';

/**
 * A temporary folder for the test: what it opens there through `track` is closed, and the folder
 * removed, when the test ends.
 */
export function temporaryFolder(): {
  readonly dir: string;
  track<T extends { close(): void }>(opened: T): T;
} {
  const dir = mkdtempSync(join(tmpdir(), 'md-db-'));
  const open: { close(): void }[] = [];
  onTestFinished(() => {
    for (const opened of open) opened.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    track: (opened) => {
      open.push(opened);
      return opened;
    },
  };
}

/** `data.sqlite` in a temporary folder, opened as often as a test needs (a restart). */
export function temporaryDataFile(): {
  readonly path: string;
  readonly logger: RecordingLogger;
  open(): DataStore;
} {
  const folder = temporaryFolder();
  const path = join(folder.dir, 'data.sqlite');
  const logger = new RecordingLogger();
  return {
    path,
    logger,
    open: () => {
      const opened = openDataStore(path, logger);
      if (!opened.ok) throw new Error(`could not open: ${JSON.stringify(opened.error)}`);
      return folder.track(opened.store);
    },
  };
}

/** A fresh `data.sqlite`, removed when the test ends. */
export function temporaryStore(): { readonly store: DataStore; readonly logger: RecordingLogger } {
  const file = temporaryDataFile();
  return { store: file.open(), logger: file.logger };
}

/** Writes `sql` past `query_only`, as another release writing the file would. */
function plant(database: Database, sql: string, ...params: (string | number)[]): void {
  const queryOnly = Number(database.get('PRAGMA query_only')?.query_only ?? 0);
  database.exec('PRAGMA query_only = 0');
  database.run(sql, ...params);
  database.exec(`PRAGMA query_only = ${queryOnly}`);
}

const DOCUMENT_TABLE_OF = {
  watchlists: 'watchlist',
  layouts: 'saved_view',
  scripts: 'script',
  priceAlerts: 'price_alert',
  pineAlerts: 'pine_alert_subscription',
  webhooks: 'webhook_endpoint',
  portfolios: 'portfolio',
  paperAccounts: 'paper_account',
} as const;

/** The statement that plants an unreadable row in `collection`, with its parameters. */
function plantingOf(collection: UnreadableIn, id: string): [string, ...(string | number)[]] {
  const setting = `INSERT INTO setting (key, revision, value) VALUES (?, 0, ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  switch (collection.kind) {
    case 'flags':
      return [setting, 'watchlist.flags', UNREADABLE];
    case 'settings':
      return [setting, 'settings', UNREADABLE];
    case 'push':
      return [
        'INSERT INTO push_device (id, endpoint, payload) VALUES (?, ?, ?)',
        id,
        `https://push.example/${id}`,
        UNREADABLE,
      ];
    case 'drawings':
      return [
        `INSERT INTO drawing (id, revision, payload) VALUES (?, 0, ?)
         ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        drawingKey(collection.market),
        UNREADABLE,
      ];
    case 'paperBook':
      return [
        'INSERT INTO paper_order (account_id, id, at, open, payload) VALUES (?, ?, 0, 1, ?)',
        collection.accountId,
        id,
        UNREADABLE,
      ];
    case 'ledger':
      return [
        `INSERT INTO portfolio_transaction (id, portfolio_id, time, revision, payload)
         VALUES (?, ?, 0, 0, ?)`,
        id,
        collection.portfolioId,
        UNREADABLE,
      ];
    case 'history':
      return [
        'INSERT INTO portfolio_snapshot (portfolio_id, time, payload) VALUES (?, 0, ?)',
        collection.portfolioId,
        UNREADABLE,
      ];
    default:
      return [
        `INSERT INTO ${DOCUMENT_TABLE_OF[collection.kind]} (id, position, revision, payload)
         VALUES (?, (SELECT COALESCE(MAX(position), 0) + 1 FROM ${DOCUMENT_TABLE_OF[collection.kind]}), 0, ?)`,
        id,
        UNREADABLE,
      ];
  }
}

let planted = 0;

/** Gives `collection` a row this version cannot read. */
export function plantUnreadable(database: Database, collection: UnreadableIn): void {
  planted += 1;
  const [sql, ...params] = plantingOf(collection, `planted-${planted}`);
  plant(database, sql, ...params);
}

const PAYLOAD_TABLES = [
  'watchlist',
  'saved_view',
  'script',
  'price_alert',
  'pine_alert_subscription',
  'webhook_endpoint',
  'portfolio',
  'paper_account',
  'drawing',
  'push_device',
  'alert_event',
  'paper_order',
  'paper_fill',
  'paper_trade',
  'paper_position',
  'portfolio_transaction',
  'portfolio_snapshot',
] as const;

function openSqlite(): Opened {
  const { store } = temporaryStore();
  const { database } = store;
  return {
    repositories: store,
    faults: {
      unreadable: (collection) => plantUnreadable(database, collection),
      failWrites: () => database.exec('PRAGMA query_only = 1'),
      heal: () => {
        database.exec('PRAGMA query_only = 0');
        for (const table of PAYLOAD_TABLES) {
          database.run(`DELETE FROM ${table} WHERE payload = ?`, UNREADABLE);
        }
        database.run('DELETE FROM setting WHERE value = ?', UNREADABLE);
      },
    },
  };
}

export const BACKENDS: readonly Backend[] = [
  { name: 'memory', open: openMemory },
  { name: 'sqlite', open: openSqlite },
];
