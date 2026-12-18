import {
  PaperAccount,
  PaperClosedTrade,
  PaperFill,
  type PaperOrder,
  PaperOrder as PaperOrderSchema,
  PaperPosition,
} from '@md/protocol/paper';
import { describe, expect, it } from 'vitest';
import { BACKENDS, temporaryDataFile } from './test/backends.ts';
import { fill, HOUR, order, paperAccount, position, T0, trade, value } from './test/fixtures.ts';

const unreadable = { ok: false, error: { code: 'storage_unavailable', reason: 'unreadable' } };

for (const backend of BACKENDS) {
  describe(`${backend.name} paper`, () => {
    it('selects a new account, and clears the selection when it goes', () => {
      const { paper } = backend.open().repositories;
      const first = value(paper.createAccount(paperAccount));
      expect(PaperAccount.parse(first)).toMatchObject({ revision: 0, name: 'Paper Trading' });
      const second = value(paper.createAccount({ ...paperAccount, name: 'Scalping' }));
      expect(paper.selectedAccountId()).toBe(second.id);
      value(paper.select(first.id));
      expect(paper.selectedAccountId()).toBe(first.id);
      expect(paper.select('missing')).toEqual({ ok: false, error: { code: 'not_found' } });
      expect(paper.removeAccount(first.id, 1)).toEqual({
        ok: false,
        error: { code: 'revision_conflict', revision: 0 },
      });
      value(paper.removeAccount(first.id, 0));
      expect(paper.selectedAccountId()).toBeUndefined();
      expect(paper.accounts()).toEqual([second]);
      expect(paper.removeAccount(first.id, 0)).toEqual({ ok: false, error: { code: 'not_found' } });
    });

    it('commits an engine step all at once, at the account’s revision', () => {
      const { paper } = backend.open().repositories;
      const created = value(paper.createAccount(paperAccount));
      const placed = [order(created.id, 'order-1', T0), order(created.id, 'order-2', T0 + HOUR)];
      const book = value(paper.commit({ account: created, orders: placed }, 0));
      expect(book.account.revision).toBe(1);
      expect(book.openOrders.map((held) => held.id)).toEqual(['order-2', 'order-1']);
      const filledOrder: PaperOrder = {
        ...order(created.id, 'order-1', T0),
        filledQuantity: 1,
        averageFillPrice: 90_000,
        status: 'filled',
        reservedMargin: 0,
      };
      const filled = fill(created.id, 'fill-1', T0 + 2 * HOUR);
      const held = position(created.id, T0 + 2 * HOUR);
      const after = value(
        paper.commit(
          {
            account: { ...book.account, cashBalance: 10_000 },
            orders: [filledOrder],
            fills: [filled],
            positions: [held],
          },
          1,
        ),
      );
      expect(after.account).toMatchObject({ revision: 2, cashBalance: 10_000 });
      expect(after.openOrders.map((open) => open.id)).toEqual(['order-2']);
      expect(after.positions.map((open) => PaperPosition.parse(open))).toEqual([held]);
      expect(value(paper.book(created.id))).toEqual(after);
      expect(paper.commit({ account: book.account }, 1)).toEqual({
        ok: false,
        error: { code: 'revision_conflict', revision: 2 },
      });
      const orders = value(paper.orders(created.id, { limit: 1 }));
      expect(orders.items.map((open) => PaperOrderSchema.parse(open).id)).toEqual(['order-2']);
      const older = value(paper.orders(created.id, { limit: 5, cursor: orders.nextCursor }));
      expect(older.items).toEqual([filledOrder]);
      expect(
        value(paper.fills(created.id, { limit: 5 })).items.map((done) => PaperFill.parse(done)),
      ).toEqual([filled]);
    });

    it('keeps the positions a step leaves out, and replaces them when it names them', () => {
      const { paper } = backend.open().repositories;
      const created = value(paper.createAccount(paperAccount));
      const long = position(created.id, T0);
      const book = value(paper.commit({ account: created, positions: [long] }, 0));
      const next = value(paper.commit({ account: book.account }, 1));
      expect(next.positions).toEqual([long]);
      expect(value(paper.commit({ account: next.account, positions: [] }, 2)).positions).toEqual(
        [],
      );
    });

    it('starts an account over without what it held', () => {
      const { paper } = backend.open().repositories;
      const created = value(paper.createAccount(paperAccount));
      const closed = trade(created.id, 'trade-1', T0 + HOUR);
      value(
        paper.commit(
          { account: created, orders: [order(created.id, 'o', T0)], trades: [closed] },
          0,
        ),
      );
      expect(
        value(paper.trades(created.id, { limit: 5 })).items.map((done) =>
          PaperClosedTrade.parse(done),
        ),
      ).toEqual([closed]);
      const reset = value(
        paper.reset({ ...created, cashBalance: 50_000, initialBalance: 50_000 }, 1),
      );
      expect(reset).toEqual({
        account: { ...created, cashBalance: 50_000, initialBalance: 50_000, revision: 2 },
        openOrders: [],
        positions: [],
      });
      expect(value(paper.orders(created.id, { limit: 5 }))).toEqual({ items: [] });
      expect(value(paper.trades(created.id, { limit: 5 }))).toEqual({ items: [] });
      expect(paper.book('missing')).toEqual({ ok: false, error: { code: 'not_found' } });
      expect(paper.fills('missing', { limit: 5 })).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
      expect(paper.reset(created, 1)).toEqual({
        ok: false,
        error: { code: 'revision_conflict', revision: 2 },
      });
    });

    it('refuses the book, its history and every step while a working order cannot be read', () => {
      const { repositories, faults } = backend.open();
      const { paper } = repositories;
      const created = value(paper.createAccount(paperAccount));
      value(paper.commit({ account: created, orders: [order(created.id, 'order-1', T0)] }, 0));
      faults.unreadable({ kind: 'paperBook', accountId: created.id });
      expect(paper.book(created.id)).toEqual(unreadable);
      expect(paper.orders(created.id, { limit: 5 })).toEqual(unreadable);
      expect(paper.commit({ account: created }, 1)).toEqual(unreadable);
      expect(paper.reset(created, 1)).toEqual(unreadable);
      expect(paper.removeAccount(created.id, 1)).toEqual(unreadable);
      faults.heal();
      expect(value(paper.book(created.id)).openOrders).toHaveLength(1);
    });

    it('refuses every write while an account cannot be read, and lists the others', () => {
      const { repositories, faults } = backend.open();
      const { paper } = repositories;
      const created = value(paper.createAccount(paperAccount));
      faults.unreadable({ kind: 'paperAccounts' });
      expect(paper.createAccount(paperAccount)).toEqual(unreadable);
      expect(paper.select(created.id)).toEqual(unreadable);
      expect(paper.commit({ account: created }, 0)).toEqual(unreadable);
      expect(paper.accounts()).toEqual([created]);
    });

    it('serves the book while only writes fail', () => {
      const { repositories, faults } = backend.open();
      const { paper } = repositories;
      const created = value(paper.createAccount(paperAccount));
      faults.failWrites();
      expect(value(paper.book(created.id)).account).toEqual(created);
      expect(paper.commit({ account: created }, 0)).toEqual({
        ok: false,
        error: { code: 'storage_unavailable', reason: 'failed' },
      });
      expect(paper.createAccount(paperAccount).ok).toBe(false);
    });
  });
}

describe('SQLite paper', () => {
  it('write a step all or none', () => {
    const store = temporaryDataFile().open();
    const created = value(store.paper.createAccount(paperAccount));
    const broken = { ...fill(created.id, 'fill-1', T0), quantity: -1 };
    expect(
      store.paper.commit(
        {
          account: { ...created, cashBalance: 1 },
          orders: [order(created.id, 'order-1', T0)],
          fills: [broken],
        },
        0,
      ),
    ).toEqual({ ok: false, error: { code: 'storage_unavailable', reason: 'failed' } });
    expect(value(store.paper.book(created.id))).toEqual({
      account: created,
      openOrders: [],
      positions: [],
    });
  });

  it('serve a finished order they cannot read with the book, but refuse its page', () => {
    const store = temporaryDataFile().open();
    const created = value(store.paper.createAccount(paperAccount));
    const book = value(
      store.paper.commit(
        { account: created, orders: [order(created.id, 'order-2', T0 + HOUR)] },
        0,
      ),
    );
    store.database.run(
      `INSERT INTO paper_order (account_id, id, at, open, payload) VALUES (?, 'order-1', ?, 0, ?)`,
      created.id,
      T0,
      JSON.stringify({ ...order(created.id, 'order-1', T0), status: 'archived' }),
    );
    expect(value(store.paper.book(created.id))).toEqual(book);
    expect(value(store.paper.orders(created.id, { limit: 1 })).items).toHaveLength(1);
    expect(store.paper.orders(created.id, { limit: 2 })).toEqual(unreadable);
    expect(
      store.paper.commit({ account: book.account, orders: [order(created.id, 'order-1', T0)] }, 1),
    ).toEqual(unreadable);
    expect(store.paper.reset(book.account, 1)).toEqual(unreadable);
    expect(value(store.paper.commit({ account: book.account }, 1)).account.revision).toBe(2);
  });

  it('delete what an account holds with it, and keep the rest across a restart', () => {
    const file = temporaryDataFile();
    const first = file.open();
    const kept = value(first.paper.createAccount(paperAccount));
    const gone = value(first.paper.createAccount({ ...paperAccount, name: 'Gone' }));
    const book = value(
      first.paper.commit(
        {
          account: kept,
          orders: [order(kept.id, 'order-1', T0)],
          fills: [fill(kept.id, 'fill-1', T0)],
          positions: [position(kept.id, T0)],
          trades: [trade(kept.id, 'trade-1', T0)],
        },
        0,
      ),
    );
    value(first.paper.commit({ account: gone, orders: [order(gone.id, 'order-9', T0)] }, 0));
    value(first.paper.removeAccount(gone.id, 1));
    expect(first.database.get('SELECT COUNT(*) AS count FROM paper_order')).toEqual({ count: 1 });
    first.close();
    const reopened = file.open();
    expect(reopened.paper.accounts()).toEqual([book.account]);
    expect(value(reopened.paper.book(kept.id))).toEqual(book);
    expect(reopened.paper.selectedAccountId()).toBeUndefined();
  });
});
