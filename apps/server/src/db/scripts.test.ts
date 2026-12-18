import { describe, expect, it } from 'vitest';
import { BACKENDS, temporaryDataFile } from './test/backends.ts';
import { script, value } from './test/fixtures.ts';

for (const backend of BACKENDS) {
  describe(`${backend.name} scripts`, () => {
    it('seeds the demos once, never again, even after they are all deleted', () => {
      const { scripts } = backend.open().repositories;
      const demos = [script, { ...script, name: 'MACD' }];
      expect(scripts.seedOnce(demos)).toEqual({ ok: true, value: true });
      const seeded = scripts.list();
      expect(seeded.map((saved) => saved.name)).toEqual(['RSI', 'MACD']);
      expect(scripts.seedOnce(demos)).toEqual({ ok: true, value: false });
      for (const saved of seeded) value(scripts.remove(saved.id, saved.revision));
      expect(scripts.seedOnce(demos)).toEqual({ ok: true, value: false });
      expect(scripts.list()).toEqual([]);
    });

    it('seeds nothing while storage is unavailable, and seeds later', () => {
      const { repositories, faults } = backend.open();
      faults.failWrites();
      expect(repositories.scripts.seedOnce([script])).toEqual({
        ok: false,
        error: { code: 'storage_unavailable', reason: 'failed' },
      });
      faults.heal();
      expect(repositories.scripts.seedOnce([script])).toEqual({ ok: true, value: true });
    });
  });
}

describe('SQLite scripts', () => {
  it('seed all the demos or none, and keep that they were seeded across a restart', () => {
    const file = temporaryDataFile();
    const store = file.open();
    store.database.exec(
      `CREATE TRIGGER refuse_bad BEFORE INSERT ON script
       WHEN json_extract(NEW.payload, '$.name') = 'Bad' BEGIN SELECT RAISE(ABORT, 'bad row'); END;`,
    );
    const demos = [script, { ...script, name: 'Bad' }];
    expect(store.scripts.seedOnce(demos).ok).toBe(false);
    expect(store.scripts.list()).toEqual([]);
    store.database.exec('DROP TRIGGER refuse_bad');
    expect(store.scripts.seedOnce(demos)).toEqual({ ok: true, value: true });
    store.close();
    const reopened = file.open();
    expect(reopened.scripts.list().map((saved) => saved.name)).toEqual(['RSI', 'Bad']);
    expect(reopened.scripts.seedOnce(demos)).toEqual({ ok: true, value: false });
  });
});
