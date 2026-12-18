// The `setting` table: single values under a key (DegenView's `Store::setting` and
// `set_setting`), here with a revision for the keyed writes that check one.
import type { Revision } from '@md/protocol/base';
import type { KeyedProvider } from '../contracts/repositories/settings.ts';
import { parseJson } from './rows.ts';
import type { Database } from './sqlite.ts';

/** Every key of the `setting` table, so no two repositories share one by accident. */
export const SETTING_KEYS = {
  settings: 'settings',
  watchlistFlags: 'watchlist.flags',
  providerKey: (provider: KeyedProvider) => `provider_key.${provider}`,
  passwordHash: 'auth.password_hash',
  vapidKeys: 'push.vapid_keys',
  selectedPaperAccount: 'paper.selected_account',
  alertsLastSeenAt: 'alerts.last_seen_at',
  scriptsSeeded: 'scripts.seeded',
} as const;

/** A stored value: its revision, and its JSON (nothing when the text is not JSON). */
export interface KeyedValue {
  readonly revision: Revision;
  readonly value: unknown;
}

export function readKeyed(database: Database, key: string): KeyedValue | undefined {
  const row = database.get('SELECT revision, value FROM setting WHERE key = ?', key);
  return row === undefined
    ? undefined
    : { revision: Number(row.revision), value: parseJson(row.value) };
}

/** Stores `value` under `key` at `revision`, and answers it as stored: a fresh copy. */
export function writeKeyed<T>(database: Database, key: string, value: T, revision: Revision): T {
  const text = JSON.stringify(value);
  database.run(
    `INSERT INTO setting (key, revision, value) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET revision = excluded.revision, value = excluded.value`,
    key,
    revision,
    text,
  );
  return JSON.parse(text) as T;
}

export function removeKeyed(database: Database, key: string): void {
  database.run('DELETE FROM setting WHERE key = ?', key);
}
