// The settings document and the sealed provider keys, in the `setting` table.
import type { Revision } from '@md/protocol/base';
import { Settings, type SettingsDocument } from '@md/protocol/settings';
import { z } from 'zod';
import type { KeyedProvider, SettingsRepository } from '../contracts/repositories/settings.ts';
import type { SealedSecret, StoreResult } from '../contracts/store.ts';
import { ok, refused } from '../contracts/store.ts';
import { readKeyed, removeKeyed, SETTING_KEYS, writeKeyed } from './keyed.ts';
import { type Context, checked, readable, unavailable, write } from './rows.ts';

const Sealed = z.string().min(1);

/**
 * The settings document under one key. A document this version cannot read reads as every
 * default, at the revision it is at, and is never overwritten: saving is refused (`unreadable`).
 */
export class SqliteSettingsRepository implements SettingsRepository {
  readonly #context: Context;

  constructor(context: Context) {
    this.#context = context;
  }

  read(): SettingsDocument {
    const held = readKeyed(this.#context.database, SETTING_KEYS.settings);
    if (held === undefined) return { revision: 0, settings: {} };
    return { revision: held.revision, settings: readable<Settings>(Settings, held.value) ?? {} };
  }

  save(settings: Settings, basedOn: Revision): StoreResult<SettingsDocument, 'revision_conflict'> {
    return write(this.#context, 'settings.save', () => {
      const held = readKeyed(this.#context.database, SETTING_KEYS.settings);
      if (held !== undefined && readable(Settings, held.value) === undefined) {
        return unavailable('unreadable');
      }
      const revision = held?.revision ?? 0;
      if (revision !== basedOn) return refused({ code: 'revision_conflict', revision });
      const invalid = checked(this.#context, 'settings', Settings, settings);
      if (invalid !== undefined) return invalid;
      const saved = writeKeyed(
        this.#context.database,
        SETTING_KEYS.settings,
        settings,
        revision + 1,
      );
      return ok({ revision: revision + 1, settings: saved });
    });
  }

  providerKey(provider: KeyedProvider): SealedSecret | undefined {
    const held = readKeyed(this.#context.database, SETTING_KEYS.providerKey(provider));
    return readable<SealedSecret>(Sealed, held?.value);
  }

  saveProviderKey(provider: KeyedProvider, key: SealedSecret | null): StoreResult<void> {
    return write(this.#context, 'settings.providerKey', () => {
      const name = SETTING_KEYS.providerKey(provider);
      if (key === null) {
        removeKeyed(this.#context.database, name);
        return ok(undefined);
      }
      const invalid = checked(this.#context, name, Sealed, key);
      if (invalid !== undefined) return invalid;
      writeKeyed(this.#context.database, name, key, 0);
      return ok(undefined);
    });
  }
}
