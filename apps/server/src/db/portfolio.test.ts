import { PortfolioTransaction } from '@md/protocol/portfolio';
import { describe, expect, it } from 'vitest';
import { BACKENDS, temporaryDataFile } from './test/backends.ts';
import { buy, DAY, point, portfolio, T0, value } from './test/fixtures.ts';

const unreadable = { ok: false, error: { code: 'storage_unavailable', reason: 'unreadable' } };

for (const backend of BACKENDS) {
  describe(`${backend.name} portfolio`, () => {
    it('keeps the ledger by time, then by entry, and writes an edit all or none', () => {
      const repository = backend.open().repositories.portfolio;
      const main = value(repository.insert(portfolio));
      const ledger = value(
        repository.editLedger(main.id, {
          insert: [buy(main.id, T0 + DAY), buy(main.id, T0), buy('elsewhere', T0)],
        }),
      );
      expect(ledger.map((transaction) => transaction.time)).toEqual([T0, T0, T0 + DAY]);
      expect(
        ledger.map((transaction) => PortfolioTransaction.parse(transaction).portfolioId),
      ).toEqual([main.id, main.id, main.id]);
      const [first, second, third] = ledger;
      if (first === undefined || second === undefined || third === undefined) {
        throw new Error('short');
      }
      expect(first.id).not.toBe(second.id);
      expect(
        repository.editLedger(main.id, {
          update: [{ transaction: { ...first, quantity: 2 }, basedOn: 0 }],
          remove: [{ id: second.id, basedOn: 3 }],
        }),
      ).toEqual({ ok: false, error: { code: 'revision_conflict', revision: 0 } });
      expect(value(repository.ledger(main.id))).toEqual(ledger);
      const edited = value(
        repository.editLedger(main.id, {
          update: [{ transaction: { ...first, quantity: 2 }, basedOn: 0 }],
          remove: [{ id: third.id, basedOn: 0 }],
        }),
      );
      expect(edited).toEqual([{ ...first, quantity: 2, revision: 1 }, second]);
      expect(repository.editLedger(main.id, { remove: [{ id: third.id, basedOn: 0 }] })).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
      expect(repository.ledger('missing')).toEqual({ ok: false, error: { code: 'not_found' } });
    });

    it('keeps one portfolio’s ledger out of another’s', () => {
      const repository = backend.open().repositories.portfolio;
      const main = value(repository.insert(portfolio));
      const savings = value(repository.insert({ ...portfolio, name: 'Savings' }));
      const [held] = value(repository.editLedger(main.id, { insert: [buy(main.id, T0)] }));
      if (held === undefined) throw new Error('empty');
      expect(value(repository.ledger(savings.id))).toEqual([]);
      expect(repository.editLedger(savings.id, { remove: [{ id: held.id, basedOn: 0 }] })).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
    });

    it('invalidates the history from the earliest moment an edit touched', () => {
      const repository = backend.open().repositories.portfolio;
      const main = value(repository.insert(portfolio));
      expect(value(repository.history(main.id))).toEqual({ points: [] });
      value(repository.editLedger(main.id, { insert: [buy(main.id, T0)] }));
      expect(value(repository.history(main.id))).toEqual({ points: [], staleFrom: T0 });
      const days = [0, 1, 2, 3, 4].map((day) => point(T0 + day * DAY));
      value(repository.saveHistory(main.id, T0, days));
      expect(value(repository.history(main.id))).toEqual({ points: days });
      value(repository.editLedger(main.id, { insert: [buy(main.id, T0 + 3 * DAY)] }));
      expect(value(repository.history(main.id))).toEqual({
        points: days.slice(0, 3),
        staleFrom: T0 + 3 * DAY,
      });
      const [held] = value(repository.ledger(main.id));
      if (held === undefined) throw new Error('empty');
      value(
        repository.editLedger(main.id, {
          update: [{ transaction: { ...held, time: T0 + 2 * DAY }, basedOn: 0 }],
        }),
      );
      expect(value(repository.history(main.id))).toEqual({ points: [], staleFrom: T0 });
      value(repository.saveHistory(main.id, T0, days.slice(0, 2), T0 + 2 * DAY));
      expect(value(repository.history(main.id))).toEqual({
        points: days.slice(0, 2),
        staleFrom: T0 + 2 * DAY,
      });
      value(repository.saveHistory(main.id, T0 + DAY, [point(T0 + DAY), point(T0 + 2 * DAY)]));
      expect(value(repository.history(main.id))).toEqual({
        points: [point(T0), point(T0 + DAY), point(T0 + 2 * DAY)],
      });
    });

    it('reorders, duplicates with the ledger, and removes the ledger with the portfolio', () => {
      const repository = backend.open().repositories.portfolio;
      const main = value(repository.insert(portfolio));
      const savings = value(repository.insert({ ...portfolio, name: 'Savings' }));
      const trading = value(repository.insert({ ...portfolio, name: 'Trading' }));
      expect(value(repository.reorder([trading.id])).map((held) => held.name)).toEqual([
        'Trading',
        'Main',
        'Savings',
      ]);
      expect(repository.reorder(['missing', main.id])).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
      value(repository.editLedger(main.id, { insert: [buy(main.id, T0 + DAY), buy(main.id, T0)] }));
      const copy = value(repository.duplicate(main.id, { ...portfolio, name: 'Main Copy' }));
      expect(repository.list().at(-1)).toEqual(copy);
      const original = value(repository.ledger(main.id));
      const copied = value(repository.ledger(copy.id));
      expect(copied.map((transaction) => transaction.portfolioId)).toEqual([copy.id, copy.id]);
      expect(copied.map((transaction) => transaction.id)).not.toEqual(original.map((t) => t.id));
      expect(value(repository.history(copy.id))).toEqual({ points: [], staleFrom: T0 });
      expect(repository.duplicate('missing', portfolio)).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
      value(repository.remove(main.id, 0));
      expect(repository.ledger(main.id)).toEqual({ ok: false, error: { code: 'not_found' } });
      expect(repository.history(main.id)).toEqual({ ok: false, error: { code: 'not_found' } });
      expect(value(repository.ledger(copy.id))).toHaveLength(2);
      expect(repository.list().map((held) => held.id)).toEqual([trading.id, savings.id, copy.id]);
    });

    it('duplicates an empty portfolio with nothing to rebuild', () => {
      const repository = backend.open().repositories.portfolio;
      const main = value(repository.insert(portfolio));
      const copy = value(repository.duplicate(main.id, { ...portfolio, name: 'Copy' }));
      expect(value(repository.history(copy.id))).toEqual({ points: [] });
    });

    it('refuses a ledger it cannot read whole, and every write that starts from it', () => {
      const { repositories, faults } = backend.open();
      const repository = repositories.portfolio;
      const main = value(repository.insert(portfolio));
      value(repository.editLedger(main.id, { insert: [buy(main.id, T0)] }));
      faults.unreadable({ kind: 'ledger', portfolioId: main.id });
      expect(repository.ledger(main.id)).toEqual(unreadable);
      expect(repository.editLedger(main.id, { insert: [buy(main.id, T0)] })).toEqual(unreadable);
      expect(repository.duplicate(main.id, { ...portfolio, name: 'Copy' })).toEqual(unreadable);
      expect(repository.remove(main.id, 0)).toEqual(unreadable);
    });

    it('refuses a history it cannot read whole', () => {
      const { repositories, faults } = backend.open();
      const repository = repositories.portfolio;
      const main = value(repository.insert(portfolio));
      value(repository.saveHistory(main.id, T0, [point(T0)]));
      faults.unreadable({ kind: 'history', portfolioId: main.id });
      expect(repository.history(main.id)).toEqual(unreadable);
      expect(repository.saveHistory(main.id, T0, [])).toEqual(unreadable);
      expect(repository.remove(main.id, 0)).toEqual(unreadable);
    });

    it('serves the ledger while only writes fail', () => {
      const { repositories, faults } = backend.open();
      const repository = repositories.portfolio;
      const main = value(repository.insert(portfolio));
      faults.failWrites();
      expect(value(repository.ledger(main.id))).toEqual([]);
      const failed = { ok: false, error: { code: 'storage_unavailable', reason: 'failed' } };
      expect(repository.editLedger(main.id, {})).toEqual(failed);
      expect(repository.saveHistory(main.id, T0, [])).toEqual(failed);
      expect(repository.reorder([])).toEqual(failed);
    });
  });
}

describe('SQLite portfolio', () => {
  it('write a ledger edit all or none', () => {
    const store = temporaryDataFile().open();
    const main = value(store.portfolio.insert(portfolio));
    const broken = { ...buy(main.id, T0 + DAY), quantity: -1 };
    expect(store.portfolio.editLedger(main.id, { insert: [buy(main.id, T0), broken] })).toEqual({
      ok: false,
      error: { code: 'storage_unavailable', reason: 'failed' },
    });
    expect(value(store.portfolio.ledger(main.id))).toEqual([]);
    expect(value(store.portfolio.history(main.id))).toEqual({ points: [] });
  });

  it('keep ledger, history and order across a restart', () => {
    const file = temporaryDataFile();
    const first = file.open();
    const main = value(first.portfolio.insert(portfolio));
    const savings = value(first.portfolio.insert({ ...portfolio, name: 'Savings' }));
    value(first.portfolio.reorder([savings.id]));
    const ledger = value(first.portfolio.editLedger(main.id, { insert: [buy(main.id, T0)] }));
    value(first.portfolio.saveHistory(main.id, T0, [point(T0)], T0 + DAY));
    first.close();
    const reopened = file.open();
    expect(reopened.portfolio.list().map((held) => held.id)).toEqual([savings.id, main.id]);
    expect(value(reopened.portfolio.ledger(main.id))).toEqual(ledger);
    expect(value(reopened.portfolio.history(main.id))).toEqual({
      points: [point(T0)],
      staleFrom: T0 + DAY,
    });
  });
});
