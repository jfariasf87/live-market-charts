import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { openDataStore } from '../db/index.ts';
import { temporaryFolder, temporaryStore } from '../db/test/backends.ts';
import { DAY, HOUR, layout, T0, value } from '../db/test/fixtures.ts';
import {
  BACKUP_INTERVAL_MS,
  BACKUP_RETRY_MS,
  BACKUPS_KEPT,
  backUp,
  backupName,
  listBackups,
  scheduleBackups,
} from './backup.ts';

/** A data store with one layout, a folder for its backups, and a clock at `T0`. */
function setUp() {
  const { store } = temporaryStore();
  value(store.layouts.insert(layout));
  const folder = temporaryFolder();
  const directory = join(folder.dir, 'backups');
  const logger = new RecordingLogger();
  const clock = new ManualClock(T0);
  return { store, folder, directory, logger, clock };
}

/** The layouts a backup holds, opened as a data store of its own. */
function layoutsIn(file: string, track: <T extends { close(): void }>(opened: T) => T) {
  const opened = openDataStore(file, new RecordingLogger());
  if (!opened.ok) throw new Error(`backup unreadable: ${JSON.stringify(opened.error)}`);
  return track(opened.store).layouts.list();
}

describe('backups', () => {
  it('names a backup by when it was taken, in UTC, so names sort by time', () => {
    expect(backupName(Date.UTC(2026, 10, 21, 3, 4, 5))).toBe('data-20261121T030405Z.sqlite');
    expect(backupName(T0) < backupName(T0 + DAY)).toBe(true);
  });

  it('copies the database whole into the folder, which it makes', () => {
    const { store, folder, directory } = setUp();
    const result = backUp(store.database, directory, T0);
    if (!result.ok) throw new Error(result.error.detail);
    expect(result.value).toEqual({
      backup: { file: join(directory, backupName(T0)), at: T0 },
      removed: [],
    });
    expect(readdirSync(directory)).toEqual([backupName(T0)]);
    expect(layoutsIn(result.value.backup.file, folder.track)).toEqual(store.layouts.list());
  });

  it(`keeps the newest ${BACKUPS_KEPT}, and never touches other files`, () => {
    const { store, directory } = setUp();
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'notes.txt'), 'mine');
    for (let day = 0; day < BACKUPS_KEPT + 3; day += 1) {
      expect(backUp(store.database, directory, T0 + day * DAY).ok).toBe(true);
    }
    const kept = listBackups(directory);
    expect(kept.map((backup) => backup.at)).toEqual(
      Array.from({ length: BACKUPS_KEPT }, (_, index) => T0 + (BACKUPS_KEPT + 2 - index) * DAY),
    );
    expect(existsSync(join(directory, 'notes.txt'))).toBe(true);
  });

  it('answers a failure as a value, leaving no partial copy', () => {
    const { store, folder } = setUp();
    const blocked = join(folder.dir, 'blocked');
    writeFileSync(blocked, 'a file where the folder should be');
    const result = backUp(store.database, join(blocked, 'backups'), T0);
    expect(result).toMatchObject({ ok: false, error: { kind: 'failed' } });
  });

  it('backs up at start, then daily, and rotates on a fake clock', async () => {
    const { store, directory, logger, clock } = setUp();
    const timer = scheduleBackups({ database: store.database, directory, clock, logger });
    await clock.advance(0);
    expect(listBackups(directory).map((backup) => backup.at)).toEqual([T0]);
    await clock.advance(BACKUP_INTERVAL_MS - 1);
    expect(listBackups(directory)).toHaveLength(1);
    await clock.advance(1);
    expect(listBackups(directory).map((backup) => backup.at)).toEqual([T0 + DAY, T0]);
    await clock.advance(20 * DAY);
    const kept = listBackups(directory);
    expect(kept).toHaveLength(BACKUPS_KEPT);
    expect(kept[0]?.at).toBe(T0 + 21 * DAY);
    expect(kept.at(-1)?.at).toBe(T0 + 8 * DAY);
    expect(
      logger.entries.filter((entry) => entry.message === 'Backed up the database'),
    ).toHaveLength(22);
    expect(logger.entries[0]?.fields).toMatchObject({ module: 'backup' });
    timer.cancel();
    await clock.advance(5 * DAY);
    expect(listBackups(directory)[0]?.at).toBe(T0 + 21 * DAY);
    expect(clock.pending).toBe(0);
  });

  it('waits for a backup made less than a day ago, across a restart', async () => {
    const { store, directory, logger, clock } = setUp();
    value(store.layouts.insert(layout));
    backUp(store.database, directory, T0 - 6 * HOUR);
    const timer = scheduleBackups({ database: store.database, directory, clock, logger });
    await clock.advance(18 * HOUR - 1);
    expect(listBackups(directory)).toHaveLength(1);
    await clock.advance(1);
    expect(listBackups(directory).map((backup) => backup.at)).toEqual([
      T0 + 18 * HOUR,
      T0 - 6 * HOUR,
    ]);
    timer.cancel();
  });

  it('removes a copy a crash left half written', async () => {
    const { store, directory, logger, clock } = setUp();
    mkdirSync(directory, { recursive: true });
    const partial = join(directory, `${backupName(T0 - DAY)}.partial`);
    writeFileSync(partial, 'half');
    const timer = scheduleBackups({ database: store.database, directory, clock, logger });
    expect(existsSync(partial)).toBe(false);
    timer.cancel();
  });

  it('logs a failed backup and tries again an hour later', async () => {
    const { store, folder, logger, clock } = setUp();
    const blocked = join(folder.dir, 'blocked');
    writeFileSync(blocked, 'a file where the folder should be');
    const directory = join(blocked, 'backups');
    const timer = scheduleBackups({ database: store.database, directory, clock, logger });
    await clock.advance(0);
    expect(logger.entries.at(-1)).toMatchObject({
      level: 'error',
      fields: { module: 'backup', directory },
      message: 'The database backup failed',
    });
    await clock.advance(BACKUP_RETRY_MS);
    expect(logger.entries.filter((entry) => entry.level === 'error')).toHaveLength(2);
    timer.cancel();
  });
});
