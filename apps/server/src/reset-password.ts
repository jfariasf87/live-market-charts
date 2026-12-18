// Forgets the password, for whoever lost it: `node apps/server/src/reset-password.ts`, or in a
// container `node reset-password.mjs`. Being able to run it on the server is the proof of
// ownership. It copies the database first, then removes the password and every session and nothing
// else; the app, running or not, asks for a new password at its next page.
import { existsSync } from 'node:fs';
import { backUp } from './backup/index.ts';
import { loadConfig } from './config.ts';
import type { Clock } from './contracts/clock.ts';
import type { Logger } from './contracts/logger.ts';
import { createSystemClock } from './contracts/system-clock.ts';
import { dataFiles, openDataStore } from './db/index.ts';
import { createLogger } from './http/logger.ts';

export type ResetResult =
  /** `backup` is the copy made first; `had` whether there was a password to forget. */
  | { readonly ok: true; readonly backup: string; readonly had: boolean }
  | {
      readonly ok: false;
      readonly error: {
        readonly kind: 'no_data' | 'unopenable' | 'backup_failed' | 'not_saved';
        readonly message: string;
      };
    };

function failed(kind: Extract<ResetResult, { ok: false }>['error']['kind'], message: string) {
  return { ok: false, error: { kind, message } } as const;
}

/** Removes the password and the sessions from the data in `dataDir`, after a backup. */
export function resetPassword(options: {
  readonly dataDir: string;
  readonly clock: Pick<Clock, 'now'>;
  readonly logger: Logger;
}): ResetResult {
  const files = dataFiles(options.dataDir);
  // Opening would make an empty database, and a mistyped folder would look like a success.
  if (!existsSync(files.data)) {
    return failed(
      'no_data',
      `There is no data in ${options.dataDir}. Set MD_DATA_DIR to the folder the app uses.`,
    );
  }
  const opened = openDataStore(files.data, options.logger);
  if (!opened.ok) {
    return failed('unopenable', `The database could not be opened: ${opened.error.kind}.`);
  }
  const { store } = opened;
  try {
    const copied = backUp(store.database, files.backups, options.clock.now());
    if (!copied.ok) {
      return failed(
        'backup_failed',
        `Nothing was changed: the backup failed (${copied.error.detail}).`,
      );
    }
    const had = store.auth.passwordHash() !== undefined;
    const cleared = store.auth.clearPassword();
    if (!cleared.ok) return failed('not_saved', 'The password could not be removed.');
    return { ok: true, backup: copied.value.backup.file, had };
  } finally {
    store.close();
  }
}

function main(): void {
  const loaded = loadConfig();
  if (!loaded.ok) {
    process.stderr.write(`${loaded.error.message}\n`);
    process.exitCode = 1;
    return;
  }
  const { dataDir } = loaded.config;
  const result = resetPassword({
    dataDir,
    clock: createSystemClock(),
    logger: createLogger({ level: 'warn', getRedactor: () => undefined }),
  });
  if (!result.ok) {
    process.stderr.write(`${result.error.message}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    [
      result.had ? 'The password is removed.' : 'No password was set.',
      `A copy of the database from before is in ${result.backup}`,
      'Open the app now and set a new password. From another device it asks for a setup code:',
      "the app writes it to its log (the start script's window, or `docker compose logs app`).",
      '',
    ].join('\n'),
  );
}

if (import.meta.main) main();
