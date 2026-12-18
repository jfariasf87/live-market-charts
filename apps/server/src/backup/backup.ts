// Daily copies of `data.sqlite`, made with `VACUUM INTO` (a consistent, compact copy taken while
// the server runs), kept 14 deep in `/data/backups`. The candle cache is not copied: it can be
// fetched again. The master key is not either: it is backed up apart from the data.
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { EpochMs } from '@md/protocol/base';
import type { Clock, Timer } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { Database } from '../db/index.ts';

/** How many backups are kept: two weeks of days. */
export const BACKUPS_KEPT = 14;

/** How long after one backup the next is due. */
export const BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** How long after a failed backup it is tried again. */
export const BACKUP_RETRY_MS = 60 * 60 * 1000;

/** `data-20261121T030000Z.sqlite`: when it was taken, in UTC, so names sort by time. */
const NAME = /^data-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.sqlite$/;

/** A copy being written; it gets its name only once it is whole. */
const PARTIAL = '.partial';

/** A backup in the folder, and when it was taken. */
export interface Backup {
  readonly file: string;
  readonly at: EpochMs;
}

/** What one backup did, or why it did not. */
export type BackupResult =
  | {
      readonly ok: true;
      readonly value: { readonly backup: Backup; readonly removed: readonly string[] };
    }
  | { readonly ok: false; readonly error: { readonly kind: 'failed'; readonly detail: string } };

/** The file name of a backup taken at `at`. */
export function backupName(at: EpochMs): string {
  const stamp = new Date(at)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  return `data-${stamp}.sqlite`;
}

function takenAt(name: string): EpochMs | undefined {
  const match = NAME.exec(name);
  if (match === null) return undefined;
  const [, year, month, day, hour, minute, second] = match;
  const at = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  return Number.isNaN(at) ? undefined : at;
}

/** The names in `directory`; none when it is missing or cannot be read. */
function namesIn(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
}

/** Removes `file` when it is there. Answers whether it is gone; one that stays is tried next time. */
function discard(file: string): boolean {
  try {
    rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** The backups in `directory`, newest first; files that are not backups are not counted. */
export function listBackups(directory: string): Backup[] {
  return namesIn(directory)
    .flatMap((name) => {
      const at = takenAt(name);
      return at === undefined ? [] : [{ file: join(directory, name), at }];
    })
    .toSorted((a, b) => b.at - a.at);
}

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Copies `database` into `directory` as the backup of `at`, then deletes all but the newest
 * `keep`. The copy is written under a temporary name and renamed when whole, so a crash never
 * leaves half a backup that would count as one.
 */
export function backUp(
  database: Database,
  directory: string,
  at: EpochMs,
  keep: number = BACKUPS_KEPT,
): BackupResult {
  const file = join(directory, backupName(at));
  const partial = `${file}${PARTIAL}`;
  try {
    mkdirSync(directory, { recursive: true });
    rmSync(partial, { force: true });
    database.run('VACUUM INTO ?', partial);
    renameSync(partial, file);
  } catch (error) {
    discard(partial);
    return { ok: false, error: { kind: 'failed', detail: detailOf(error) } };
  }
  const removed = listBackups(directory)
    .slice(Math.max(1, keep))
    .flatMap((old) => (discard(old.file) ? [old.file] : []));
  return { ok: true, value: { backup: { file, at }, removed } };
}

/** Where and how often to back up. */
export interface BackupSchedule {
  readonly database: Database;
  readonly directory: string;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly keep?: number;
}

/**
 * Backs up once a day for as long as the server runs: at start when the newest backup is a day old
 * or there is none, then a day after each one. A failed backup is logged and tried again an hour
 * later. Cancelling the timer stops the schedule.
 */
export function scheduleBackups(schedule: BackupSchedule): Timer {
  const { database, directory, clock } = schedule;
  const logger = schedule.logger.child({ module: 'backup' });
  for (const name of namesIn(directory)) {
    if (name.endsWith(PARTIAL)) discard(join(directory, name));
  }
  let timer: Timer | undefined;
  let stopped = false;
  const next = (delayMs: number) => {
    if (!stopped) timer = clock.after(delayMs, run);
  };
  const run = () => {
    const result = backUp(database, directory, clock.now(), schedule.keep);
    if (result.ok) {
      logger.info(
        { file: result.value.backup.file, removed: result.value.removed.length },
        'Backed up the database',
      );
      next(BACKUP_INTERVAL_MS);
    } else {
      logger.error({ directory, err: result.error.detail }, 'The database backup failed');
      next(BACKUP_RETRY_MS);
    }
  };
  const newest = listBackups(directory)[0];
  // A clock set back since the newest backup waits no longer than a day.
  const due = newest === undefined ? 0 : newest.at + BACKUP_INTERVAL_MS - clock.now();
  next(Math.min(due, BACKUP_INTERVAL_MS));
  return {
    cancel: () => {
      stopped = true;
      timer?.cancel();
    },
  };
}
