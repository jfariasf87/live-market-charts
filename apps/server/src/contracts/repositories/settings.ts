import type { Revision } from '@md/protocol/base';
import type { ProviderKeys } from '@md/protocol/market';
import type { Settings, SettingsDocument } from '@md/protocol/settings';
import type { SealedSecret, StoreResult } from '../store.ts';

/** The providers whose API keys the server keeps (`ProviderKeys`): Alpaca and CoinMarketCap. */
export type KeyedProvider = keyof ProviderKeys;

/**
 * The settings document and the provider keys (DegenView's `setting` table of keyed values, and
 * `service::keychain::api_keys`, here sealed by the vault instead of in the Keychain).
 *
 * `PATCH /settings` is a keyed write: the service reads the document, applies the fields the patch
 * names and saves it at the revision it read, in one step, so two tabs editing different fields
 * never undo each other.
 */
export interface SettingsRepository {
  /** The document; `{ revision: 0, settings: {} }` until the first save. */
  read(): SettingsDocument;
  /** Replaces the settings if the document is still at `basedOn`; the revision goes up by one. */
  save(settings: Settings, basedOn: Revision): StoreResult<SettingsDocument, 'revision_conflict'>;
  /** The sealed key of a provider (Alpaca's key id and secret sealed together), if one is saved. */
  providerKey(provider: KeyedProvider): SealedSecret | undefined;
  /** Saves a provider's sealed key, replacing any; `null` forgets it. */
  saveProviderKey(provider: KeyedProvider, key: SealedSecret | null): StoreResult<void>;
}
