import { SettingsDocument } from '@md/protocol/settings';
import { describe, expect, it } from 'vitest';
import type { SealedSecret } from '../contracts/store.ts';
import { BACKENDS, temporaryDataFile } from './test/backends.ts';
import { value } from './test/fixtures.ts';

for (const backend of BACKENDS) {
  describe(`${backend.name} settings`, () => {
    it('starts at revision 0 with every default, and saves at the revision read', () => {
      const { settings } = backend.open().repositories;
      expect(settings.read()).toEqual({ revision: 0, settings: {} });
      const saved = value(settings.save({ theme: 'light' }, 0));
      expect(SettingsDocument.parse(saved)).toEqual({ revision: 1, settings: { theme: 'light' } });
      expect(settings.read()).toEqual(saved);
    });

    it('returns a revision conflict as a value', () => {
      const { settings } = backend.open().repositories;
      value(settings.save({ theme: 'light' }, 0));
      expect(settings.save({ magnet: 'strong' }, 0)).toEqual({
        ok: false,
        error: { code: 'revision_conflict', revision: 1 },
      });
      expect(settings.read().settings).toEqual({ theme: 'light' });
    });

    it('keeps each provider’s sealed key until it is forgotten', () => {
      const { repositories, faults } = backend.open();
      const { settings } = repositories;
      const key = 'sealed:alpaca' as SealedSecret;
      expect(settings.providerKey('alpaca')).toBeUndefined();
      value(settings.saveProviderKey('alpaca', key));
      expect(settings.providerKey('alpaca')).toBe(key);
      expect(settings.providerKey('coin_market_cap')).toBeUndefined();
      value(settings.saveProviderKey('alpaca', null));
      expect(settings.providerKey('alpaca')).toBeUndefined();
      faults.failWrites();
      expect(settings.saveProviderKey('alpaca', key)).toEqual({
        ok: false,
        error: { code: 'storage_unavailable', reason: 'failed' },
      });
      expect(settings.save({}, 0).ok).toBe(false);
    });

    it('never overwrites a settings document it cannot read', () => {
      const { repositories, faults } = backend.open();
      const { settings } = repositories;
      value(settings.save({ theme: 'light' }, 0));
      faults.unreadable({ kind: 'settings' });
      expect(settings.save({ theme: 'dark' }, 1)).toEqual({
        ok: false,
        error: { code: 'storage_unavailable', reason: 'unreadable' },
      });
    });
  });
}

describe('SQLite settings', () => {
  it('read a document a newer version wrote as every default, at its revision', () => {
    const file = temporaryDataFile();
    const store = file.open();
    value(store.settings.save({ theme: 'light' }, 0));
    value(store.settings.save({ theme: 'light', magnet: 'weak' }, 1));
    store.database.run(
      "UPDATE setting SET value = ? WHERE key = 'settings'",
      JSON.stringify({ theme: 'sepia' }),
    );
    expect(store.settings.read()).toEqual({ revision: 2, settings: {} });
    expect(store.settings.save({}, 2).ok).toBe(false);
    expect(store.database.get("SELECT value FROM setting WHERE key = 'settings'")?.value).toBe(
      '{"theme":"sepia"}',
    );
  });

  it('keep the document, fields this version does not know included, across a restart', () => {
    const file = temporaryDataFile();
    const first = file.open();
    const withLater = { theme: 'light' as const, addedLater: 'kept' };
    value(first.settings.save(withLater, 0));
    value(first.settings.saveProviderKey('coin_market_cap', 'sealed:cmc' as SealedSecret));
    first.close();
    const reopened = file.open();
    expect(reopened.settings.read()).toEqual({ revision: 1, settings: withLater });
    expect(reopened.settings.providerKey('coin_market_cap')).toBe('sealed:cmc');
  });
});
