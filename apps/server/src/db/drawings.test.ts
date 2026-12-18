import { MarketDrawings } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import { BACKENDS, temporaryDataFile } from './test/backends.ts';
import { btc, eth, line, value } from './test/fixtures.ts';

for (const backend of BACKENDS) {
  describe(`${backend.name} drawings`, () => {
    it('gives a market nobody drew on an empty set at revision 0', () => {
      expect(backend.open().repositories.drawings.get(btc)).toEqual({
        market: btc,
        revision: 0,
        drawings: [],
      });
    });

    it('replaces a set at the revision read, keeping what a newer version wrote', () => {
      const { drawings } = backend.open().repositories;
      const newer = { id: 'future-1', tool: 'hologram', depth: 3 };
      const set = { market: btc, drawings: [line, newer], layer: 'mine' };
      const saved = value(drawings.replace(set, 0));
      expect(saved).toEqual({ ...set, revision: 1 });
      expect(MarketDrawings.parse(saved)).toEqual(saved);
      expect(drawings.get(btc)).toEqual(saved);
      expect(drawings.get(eth).revision).toBe(0);
    });

    it('returns a conflict as a value, and never lowers the revision', () => {
      const { drawings } = backend.open().repositories;
      value(drawings.replace({ market: btc, drawings: [line] }, 0));
      expect(drawings.replace({ market: btc, drawings: [] }, 0)).toEqual({
        ok: false,
        error: { code: 'revision_conflict', revision: 1 },
      });
      expect(value(drawings.replace({ market: btc, drawings: [] }, 1)).revision).toBe(2);
      expect(drawings.get(btc)).toEqual({ market: btc, revision: 2, drawings: [] });
      expect(drawings.replace({ market: btc, drawings: [line] }, 0)).toEqual({
        ok: false,
        error: { code: 'revision_conflict', revision: 2 },
      });
    });

    it('never replaces a set it cannot read', () => {
      const { repositories, faults } = backend.open();
      const { drawings } = repositories;
      value(drawings.replace({ market: btc, drawings: [line] }, 0));
      faults.unreadable({ kind: 'drawings', market: btc });
      expect(drawings.replace({ market: btc, drawings: [] }, 1)).toEqual({
        ok: false,
        error: { code: 'storage_unavailable', reason: 'unreadable' },
      });
    });

    it('refuses a set while the disk fails', () => {
      const { repositories, faults } = backend.open();
      faults.failWrites();
      expect(repositories.drawings.replace({ market: btc, drawings: [line] }, 0)).toEqual({
        ok: false,
        error: { code: 'storage_unavailable', reason: 'failed' },
      });
      expect(repositories.drawings.get(btc).revision).toBe(0);
    });
  });
}

describe('SQLite drawings', () => {
  it('read a set they cannot read as empty at its revision, and leave other markets alone', () => {
    const store = temporaryDataFile().open();
    value(store.drawings.replace({ market: btc, drawings: [line] }, 0));
    value(store.drawings.replace({ market: btc, drawings: [line] }, 1));
    store.database.run("UPDATE drawing SET payload = 'not json' WHERE id = 'binance:BTCUSDT'");
    expect(store.drawings.get(btc)).toEqual({ market: btc, revision: 2, drawings: [] });
    expect(value(store.drawings.replace({ market: eth, drawings: [line] }, 0)).revision).toBe(1);
    expect(store.database.get("SELECT payload FROM drawing WHERE id = 'binance:BTCUSDT'")).toEqual({
      payload: 'not json',
    });
  });

  it('keep each market’s set across a restart', () => {
    const file = temporaryDataFile();
    const first = file.open();
    const saved = value(first.drawings.replace({ market: eth, drawings: [line] }, 0));
    first.close();
    expect(file.open().drawings.get(eth)).toEqual(saved);
  });
});
