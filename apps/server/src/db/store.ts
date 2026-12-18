// `data.sqlite` and every repository over it: what the composition root (S-02) opens at boot and
// hands to the services.
import { join } from 'node:path';
import type { Logger } from '../contracts/logger.ts';
import type { AlertEventRepository } from '../contracts/repositories/alert-events.ts';
import type { AlertRepository } from '../contracts/repositories/alerts.ts';
import type { AuthRepository } from '../contracts/repositories/auth.ts';
import type { DrawingRepository } from '../contracts/repositories/drawings.ts';
import type { LayoutRepository } from '../contracts/repositories/layouts.ts';
import type { PaperRepository } from '../contracts/repositories/paper.ts';
import type { PortfolioRepository } from '../contracts/repositories/portfolio.ts';
import type { PushRepository } from '../contracts/repositories/push.ts';
import type { ScriptRepository } from '../contracts/repositories/scripts.ts';
import type { SettingsRepository } from '../contracts/repositories/settings.ts';
import type { WatchlistRepository } from '../contracts/repositories/watchlists.ts';
import type { WebhookRepository } from '../contracts/repositories/webhooks.ts';
import { SqliteAlertEventRepository } from './alert-events.ts';
import { SqliteAuthRepository } from './auth.ts';
import { SqliteAlertRepository, SqliteLayoutRepository } from './documents.ts';
import { SqliteDrawingRepository } from './drawings.ts';
import { type OpenFailure, openDatabase } from './open.ts';
import { SqlitePaperRepository } from './paper.ts';
import { SqlitePortfolioRepository } from './portfolio.ts';
import { SqlitePushRepository } from './push.ts';
import type { Context } from './rows.ts';
import { DATA_MIGRATIONS } from './schema.ts';
import { SqliteScriptRepository } from './scripts.ts';
import { SqliteSettingsRepository } from './settings.ts';
import type { Database } from './sqlite.ts';
import { SqliteWatchlistRepository } from './watchlists.ts';
import { SqliteWebhookRepository } from './webhooks.ts';

/** Where the server keeps its files under the data folder (`/data` in the image). */
export function dataFiles(dataDir: string): {
  readonly data: string;
  readonly candles: string;
  readonly backups: string;
} {
  return {
    data: join(dataDir, 'data.sqlite'),
    candles: join(dataDir, 'cache', 'candles.sqlite'),
    backups: join(dataDir, 'backups'),
  };
}

/** One repository per stored domain, as the services take them. */
export interface Repositories {
  readonly settings: SettingsRepository;
  readonly auth: AuthRepository;
  readonly watchlists: WatchlistRepository;
  readonly layouts: LayoutRepository;
  readonly drawings: DrawingRepository;
  readonly scripts: ScriptRepository;
  readonly alerts: AlertRepository;
  readonly alertEvents: AlertEventRepository;
  readonly webhooks: WebhookRepository;
  readonly push: PushRepository;
  readonly paper: PaperRepository;
  readonly portfolio: PortfolioRepository;
}

/** The open `data.sqlite`: its repositories, the database (for backups), and closing it. */
export interface DataStore extends Repositories {
  readonly database: Database;
  close(): void;
}

/** Every repository over an open `data.sqlite`. */
function repositoriesOver(database: Database, logger: Logger): Repositories {
  const context: Context = { database, logger };
  const alerts = new SqliteAlertRepository(context);
  return {
    settings: new SqliteSettingsRepository(context),
    auth: new SqliteAuthRepository(context),
    watchlists: new SqliteWatchlistRepository(context),
    layouts: new SqliteLayoutRepository(context),
    drawings: new SqliteDrawingRepository(context),
    scripts: new SqliteScriptRepository(context),
    alerts,
    alertEvents: new SqliteAlertEventRepository(context, alerts),
    webhooks: new SqliteWebhookRepository(context),
    push: new SqlitePushRepository(context),
    paper: new SqlitePaperRepository(context),
    portfolio: new SqlitePortfolioRepository(context),
  };
}

/**
 * Opens `data.sqlite` at `path`: checked whole and migrated, or why not. A damaged file, or one a
 * newer release wrote, is never opened for writing: the server stops and says so, and the user
 * restores a backup or updates.
 */
export function openDataStore(
  path: string,
  logger: Logger,
):
  | { readonly ok: true; readonly store: DataStore }
  | { readonly ok: false; readonly error: OpenFailure } {
  const log = logger.child({ module: 'db' });
  const opened = openDatabase(path, DATA_MIGRATIONS, log);
  if (!opened.ok) return opened;
  const { database } = opened;
  return {
    ok: true,
    store: { ...repositoriesOver(database, log), database, close: () => database.close() },
  };
}
