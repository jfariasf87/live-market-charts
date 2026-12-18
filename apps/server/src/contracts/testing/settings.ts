import type { Revision } from '@md/protocol/base';
import type { Settings, SettingsDocument } from '@md/protocol/settings';
import type { KeyedProvider, SettingsRepository } from '../repositories/settings.ts';
import type { SealedSecret, StorageFault, StoreResult } from '../store.ts';
import { ok, refused } from '../store.ts';
import { copy, unavailable } from './shared.ts';

/** The settings document and provider keys in memory; `fault` refuses every write. */
export class MemorySettingsRepository implements SettingsRepository {
  fault: StorageFault | undefined;
  #document: SettingsDocument = { revision: 0, settings: {} };
  readonly #keys = new Map<KeyedProvider, SealedSecret>();

  read(): SettingsDocument {
    return copy(this.#document);
  }

  save(settings: Settings, basedOn: Revision): StoreResult<SettingsDocument, 'revision_conflict'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const { revision } = this.#document;
    if (revision !== basedOn) return refused({ code: 'revision_conflict', revision });
    this.#document = { revision: revision + 1, settings: copy(settings) };
    return ok(copy(this.#document));
  }

  providerKey(provider: KeyedProvider): SealedSecret | undefined {
    return this.#keys.get(provider);
  }

  saveProviderKey(provider: KeyedProvider, key: SealedSecret | null): StoreResult<void> {
    if (this.fault !== undefined) return unavailable(this.fault);
    if (key === null) this.#keys.delete(provider);
    else this.#keys.set(provider, key);
    return ok(undefined);
  }
}
