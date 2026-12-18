import { MarketFlags } from '@md/protocol/watchlist';
import { describe, expect, it } from 'vitest';
import { BACKENDS, temporaryDataFile } from './test/backends.ts';
import { btc, eth, value, watchlist } from './test/fixtures.ts';

const unreadable = { ok: false, error: { code: 'storage_unavailable', reason: 'unreadable' } };

for (const backend of BACKENDS) {
  describe(`${backend.name} watchlist flags`, () => {
    it('saves the flags at the revision read and returns a conflict as a value', () => {
      const { watchlists } = backend.open().repositories;
      expect(watchlists.flags()).toEqual({ revision: 0, flags: [] });
      const flagged = value(watchlists.saveFlags([{ market: btc, color: 'red' }], 0));
      expect(MarketFlags.parse(flagged)).toEqual({
        revision: 1,
        flags: [{ market: btc, color: 'red' }],
      });
      expect(watchlists.saveFlags([], 0)).toEqual({
        ok: false,
        error: { code: 'revision_conflict', revision: 1 },
      });
      expect(watchlists.flags()).toEqual(flagged);
      expect(value(watchlists.saveFlags([], 1))).toEqual({ revision: 2, flags: [] });
    });

    it('turns every change off while a list cannot be read', () => {
      const { repositories, faults } = backend.open();
      const { watchlists } = repositories;
      const favorites = value(watchlists.insert(watchlist));
      faults.unreadable({ kind: 'watchlists' });
      expect(watchlists.saveFlags([{ market: eth, color: 'green' }], 0)).toEqual(unreadable);
      expect(watchlists.list()).toEqual([favorites]);
    });

    it('turns every change off while the flags cannot be read', () => {
      const { repositories, faults } = backend.open();
      const { watchlists } = repositories;
      value(watchlists.saveFlags([{ market: btc, color: 'red' }], 0));
      faults.unreadable({ kind: 'flags' });
      expect(watchlists.insert(watchlist)).toEqual(unreadable);
      expect(watchlists.saveFlags([], 1)).toEqual(unreadable);
    });

    it('refuses the flags while the disk fails', () => {
      const { repositories, faults } = backend.open();
      faults.failWrites();
      expect(repositories.watchlists.saveFlags([], 0)).toEqual({
        ok: false,
        error: { code: 'storage_unavailable', reason: 'failed' },
      });
    });
  });
}

describe('SQLite watchlist flags', () => {
  it('read flags this version cannot read as none, at their revision', () => {
    const store = temporaryDataFile().open();
    value(store.watchlists.saveFlags([{ market: btc, color: 'red' }], 0));
    store.database.run(
      "UPDATE setting SET value = ? WHERE key = 'watchlist.flags'",
      JSON.stringify([{ market: btc, color: 'ultraviolet' }]),
    );
    expect(store.watchlists.flags()).toEqual({ revision: 1, flags: [] });
  });

  it('refuse to store a market flagged twice, which they could not read back', () => {
    const store = temporaryDataFile().open();
    const twice = [
      { market: btc, color: 'red' as const },
      { market: btc, color: 'green' as const },
    ];
    expect(store.watchlists.saveFlags(twice, 0)).toEqual({
      ok: false,
      error: { code: 'storage_unavailable', reason: 'failed' },
    });
    expect(store.watchlists.flags()).toEqual({ revision: 0, flags: [] });
  });
});
