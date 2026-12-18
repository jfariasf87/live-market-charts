// The password reset: the password and the sessions go, everything else and a copy from before
// stay, a running server notices, and a wrong folder changes nothing.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RecordingLogger } from './contracts/testing/logger.ts';
import { dataFiles, openDataStore } from './db/index.ts';
import { temporaryFolder } from './db/test/backends.ts';
import { layout, session, T0, value } from './db/test/fixtures.ts';
import { resetPassword } from './reset-password.ts';

const logger = new RecordingLogger();
const clock = { now: () => T0 };

/** A data folder and how to open its database, closed when the test ends. */
function setUp() {
  const { dir: dataDir, track } = temporaryFolder();
  const open = (file = dataFiles(dataDir).data) => {
    const opened = openDataStore(file, logger);
    if (!opened.ok) throw new Error(`not opened: ${opened.error.kind}`);
    return track(opened.store);
  };
  return { dataDir, open };
}

describe('the password reset', () => {
  it('forgets the password and the sessions while the server runs, after a copy', () => {
    const { dataDir, open } = setUp();
    const running = open();
    value(running.layouts.insert(layout));
    value(running.auth.savePasswordHash('$scrypt$x'));
    value(running.auth.insertSession(session('hash-phone', T0)));

    const result = resetPassword({ dataDir, clock, logger });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.had).toBe(true);
    expect(running.auth.passwordHash()).toBeUndefined();
    expect(running.auth.sessions()).toEqual([]);
    expect(running.layouts.list()).toHaveLength(1);

    const copy = open(result.backup);
    expect(copy.auth.passwordHash()).toBe('$scrypt$x');
    expect(copy.auth.sessions()).toHaveLength(1);
  });

  it('says when there was no password', () => {
    const { dataDir, open } = setUp();
    open();
    expect(resetPassword({ dataDir, clock, logger })).toMatchObject({ ok: true, had: false });
  });

  it('makes no data in a folder that has none', () => {
    const { dataDir } = setUp();
    const result = resetPassword({ dataDir, clock, logger });
    expect(result).toMatchObject({ ok: false, error: { kind: 'no_data' } });
    expect(!result.ok && result.error.message).toContain(dataDir);
    expect(existsSync(dataFiles(dataDir).data)).toBe(false);
  });

  it('keeps the password when the copy or the database fails', () => {
    const { dataDir, open } = setUp();
    const store = open();
    value(store.auth.savePasswordHash('$scrypt$x'));
    // A file where the folder of backups should be.
    const { backups } = dataFiles(dataDir);
    rmSync(backups, { recursive: true, force: true });
    writeFileSync(backups, '');
    expect(resetPassword({ dataDir, clock, logger })).toMatchObject({
      ok: false,
      error: { kind: 'backup_failed' },
    });
    expect(store.auth.passwordHash()).toBe('$scrypt$x');

    const other = join(dataDir, 'other');
    mkdirSync(other);
    writeFileSync(dataFiles(other).data, 'not a database, however long this text goes on for');
    expect(resetPassword({ dataDir: other, clock, logger })).toMatchObject({
      ok: false,
      error: { kind: 'unopenable' },
    });
  });
});
