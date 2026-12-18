// Ported from DegenView src/model/portfolio/ledger.rs (GPL-3.0-only).

import type { EntityId } from '@md/protocol/base';
import type { PortfolioAsset, PortfolioTransaction } from '@md/protocol/portfolio';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { marketKey } from '../../market/instrument/index.ts';
import {
  holdingsAndClosed,
  replayOrderedTransactions,
  valuePositions,
} from '../accounting/index.ts';
import { emptyLedgerSnapshot, type PortfolioQuote, type PortfolioResult } from '../types/index.ts';
import { type LedgerContext, PortfolioLedger } from './index.ts';

function unwrap<T>(result: PortfolioResult<T>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(`Unexpected error: ${result.error.kind}`);
  }
  return result.value;
}

function makeClock(start = 1_000): () => number {
  let tick = start;
  return () => {
    const current = tick;
    tick += 1;
    return current;
  };
}

/** Ids as the server hands them out: opaque, in sequence. */
function makeIds(): () => EntityId {
  let next = 0;
  return () => {
    next += 1;
    return `id_${next}`;
  };
}

function context(): LedgerContext {
  return { now: makeClock(), mintId: makeIds() };
}

function asset(key: string): PortfolioAsset {
  return {
    market: { source: 'binance', symbol: key },
    symbol: key,
    name: '',
    quoteCurrency: 'usd',
  };
}

function transaction(
  id: number | EntityId,
  portfolio: EntityId,
  key: string,
  quantity: number,
  price: number,
  overrides: Partial<PortfolioTransaction> = {},
): PortfolioTransaction {
  return {
    id: String(id),
    revision: 0,
    portfolioId: portfolio,
    asset: asset(key),
    type: 'buy',
    quantity,
    price,
    priceCurrency: 'usd',
    fee: 0,
    feeCurrency: 'usd',
    time: 1_000,
    notes: '',
    source: 'manual',
    externalId: undefined,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

function ledgerWithTwoPortfolios(): { ledger: PortfolioLedger; a: EntityId; b: EntityId } {
  const ledger = new PortfolioLedger(emptyLedgerSnapshot(), context());
  const a = unwrap(ledger.createPortfolio('A', 'usd'));
  const b = unwrap(ledger.createPortfolio('B', 'usd'));
  return { ledger, a, b };
}

describe('portfolio ledger (DegenView ledger.rs)', () => {
  it('counter_ignores_ids_that_arrived_from_another_mac', () => {
    // DegenView's counter skips the ids synced from another Mac (`GLOBAL_BASE | (9 << 24) | 1`).
    // Here every id comes from the injected generator, so the ids a ledger already holds, that
    // one included, never decide the next.
    const firstLedger = new PortfolioLedger(emptyLedgerSnapshot(), context());
    unwrap(firstLedger.createPortfolio('Mine', 'usd'));
    const snapshot = firstLedger.snapshot();
    const foreign = {
      ...snapshot,
      portfolios: snapshot.portfolios.map((portfolio) => ({
        ...portfolio,
        id: '36028797169958913',
      })),
    };
    const ledger = new PortfolioLedger(foreign, { now: makeClock(), mintId: () => 'pf_local' });
    expect(unwrap(ledger.createPortfolio('Local', 'usd'))).toBe('pf_local');
  });

  it('create_and_duplicate_portfolio', () => {
    const ledger = new PortfolioLedger(emptyLedgerSnapshot(), context());
    const id = unwrap(ledger.createPortfolio('  Main  ', 'usd'));
    expect(ledger.snapshot().portfolios[0]?.name).toBe('Main');
    expect(ledger.snapshot().selectedPortfolioId).toBe(id);

    unwrap(ledger.addTransaction(transaction(100, id, 'btc', 1.0, 50.0)));
    const copy = unwrap(ledger.duplicatePortfolio(id));
    expect(copy).not.toBe(id);
    expect(ledger.snapshot().portfolios).toHaveLength(2);
    expect(ledger.snapshot().portfolios[1]?.name).toBe('Main Copy');
    const copiedTx = ledger.snapshot().transactions.find((tx) => tx.portfolioId === copy);
    expect(copiedTx?.source).toBe('manual');
    expect(copiedTx?.quantity).toBe(1.0);
  });

  it('delete_removes_transactions_and_reselects', () => {
    const ledger = new PortfolioLedger(emptyLedgerSnapshot(), context());
    const first = unwrap(ledger.createPortfolio('A', 'usd'));
    const second = unwrap(ledger.createPortfolio('B', 'usd'));
    unwrap(ledger.addTransaction(transaction(100, first, 'btc', 1.0, 50.0)));
    unwrap(ledger.deletePortfolio(first));
    expect(ledger.snapshot().portfolios).toHaveLength(1);
    expect(ledger.snapshot().transactions).toEqual([]);
    expect(ledger.snapshot().selectedPortfolioId).toBe(second);
  });

  it('delete_transaction_revalidates_remaining_holdings', () => {
    const ledger = new PortfolioLedger(emptyLedgerSnapshot(), context());
    const portfolio = unwrap(ledger.createPortfolio('A', 'usd'));
    unwrap(ledger.addTransaction(transaction(1, portfolio, 'btc', 1.0, 50.0)));
    const sell = transaction(2, portfolio, 'btc', 1.0, 60.0, { type: 'sell' });
    unwrap(ledger.addTransaction(sell));
    const deleted = ledger.deleteTransaction('1');
    expect(deleted.ok).toBe(false);
    if (!deleted.ok) {
      expect(deleted.error.kind).toBe('insufficient_holdings');
    }
  });

  it('add_rejects_unknown_portfolio_and_bad_quantity', () => {
    const ledger = new PortfolioLedger(emptyLedgerSnapshot(), context());
    const bad = transaction(1, '999', 'btc', 1.0, 50.0);
    expect(ledger.addTransaction(bad)).toEqual({
      ok: false,
      error: { kind: 'portfolio_not_found' },
    });
    const portfolio = unwrap(ledger.createPortfolio('A', 'usd'));
    const zeroQty = { ...bad, portfolioId: portfolio, quantity: 0.0 };
    expect(ledger.addTransaction(zeroQty)).toEqual({
      ok: false,
      error: { kind: 'invalid_quantity' },
    });
  });

  it('moving_a_purchase_away_from_its_sales_is_refused', () => {
    const { ledger, a, b } = ledgerWithTwoPortfolios();
    unwrap(ledger.addTransaction(transaction(1, a, 'btc', 1.0, 50.0)));
    unwrap(ledger.addTransaction(transaction(2, a, 'btc', 1.0, 60.0, { type: 'sell' })));
    const moved = { ...transaction(1, a, 'btc', 1.0, 50.0), portfolioId: b };
    const result = ledger.updateTransaction(moved);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('insufficient_holdings');
    }
    // Nothing moved.
    expect(ledger.snapshot().transactions.every((tx) => tx.portfolioId === a)).toBe(true);
  });

  it('moving_a_purchase_nothing_depends_on_is_allowed_and_invalidates_both', () => {
    const { ledger, a, b } = ledgerWithTwoPortfolios();
    unwrap(ledger.addTransaction(transaction(1, a, 'btc', 1.0, 50.0)));
    const moved = { ...transaction(1, a, 'btc', 1.0, 50.0), portfolioId: b };
    unwrap(ledger.updateTransaction(moved));
    expect(ledger.snapshot().transactions[0]?.portfolioId).toBe(b);
    expect(ledger.snapshot().invalidatedAfter[a]).toBeDefined();
    expect(ledger.snapshot().invalidatedAfter[b]).toBeDefined();
  });

  it('update_and_import_refuse_an_unknown_portfolio', () => {
    const { ledger, a } = ledgerWithTwoPortfolios();
    unwrap(ledger.addTransaction(transaction(1, a, 'btc', 1.0, 50.0)));
    const elsewhere = { ...transaction(1, a, 'btc', 1.0, 50.0), portfolioId: '999' };
    expect(ledger.updateTransaction(elsewhere)).toEqual({
      ok: false,
      error: { kind: 'portfolio_not_found' },
    });
    expect(ledger.importTransactions([transaction(5, '999', 'btc', 1.0, 50.0)])).toEqual({
      ok: false,
      error: { kind: 'portfolio_not_found' },
    });
    expect(ledger.snapshot().transactions).toHaveLength(1);
  });

  it('a_transaction_needs_an_asset_and_a_sane_price_and_fee', () => {
    const { ledger, a } = ledgerWithTwoPortfolios();
    const noAsset = transaction(1, a, 'btc', 1.0, 50.0, {
      asset: { ...asset('btc'), market: { source: 'binance', symbol: '  ' } },
    });
    expect(ledger.addTransaction(noAsset)).toEqual({
      ok: false,
      error: { kind: 'invalid_asset' },
    });

    const negative = transaction(2, a, 'btc', 1.0, -1.0, { price: -1.0 });
    expect(ledger.addTransaction(negative)).toEqual({
      ok: false,
      error: { kind: 'invalid_price' },
    });

    const nanFee = transaction(3, a, 'btc', 1.0, 50.0, { fee: Number.NaN });
    expect(ledger.addTransaction(nanFee).ok).toBe(false);

    const nanQuantity = transaction(4, a, 'btc', Number.NaN, 50.0);
    expect(ledger.addTransaction(nanQuantity)).toEqual({
      ok: false,
      error: { kind: 'invalid_quantity' },
    });

    // A free asset (airdrop, reward) is still fine.
    unwrap(ledger.addTransaction(transaction(5, a, 'btc', 1.0, 0.0)));
  });

  it('duplicating_twice_gives_distinct_names_within_the_limit', () => {
    const { ledger, a } = ledgerWithTwoPortfolios();
    const first = unwrap(ledger.duplicatePortfolio(a));
    const second = unwrap(ledger.duplicatePortfolio(a));
    const nameOf = (id: EntityId) => ledger.snapshot().portfolios.find((p) => p.id === id)?.name;
    expect(nameOf(first)).toBe('A Copy');
    expect(nameOf(second)).toBe('A Copy 2');
  });
});

describe('portfolio ledger additional operations', () => {
  it('supports reorder, reorderByIds, select, updatePortfolio, remapAsset and storeSnapshots', () => {
    const ledger = new PortfolioLedger(emptyLedgerSnapshot(), context());
    const a = unwrap(ledger.createPortfolio('A', 'usd'));
    const b = unwrap(ledger.createPortfolio('B', 'eur'));
    const c = unwrap(ledger.createPortfolio('C', 'gbp'));

    ledger.reorder([2], 0);
    expect(ledger.snapshot().portfolios.map((p) => p.id)).toEqual([c, a, b]);

    unwrap(ledger.reorderByIds([b, c, a]));
    expect(ledger.snapshot().portfolios.map((p) => p.id)).toEqual([b, c, a]);

    unwrap(ledger.select(a));
    expect(ledger.snapshot().selectedPortfolioId).toBe(a);
    expect(ledger.select('missing')).toEqual({ ok: false, error: { kind: 'portfolio_not_found' } });

    const portfolioA = ledger.snapshot().portfolios.find((p) => p.id === a);
    expect(portfolioA).toBeDefined();
    if (portfolioA) {
      unwrap(ledger.updatePortfolio({ ...portfolioA, name: 'Alpha' }));
    }
    expect(ledger.snapshot().portfolios.find((p) => p.id === a)?.name).toBe('Alpha');

    unwrap(ledger.addTransaction(transaction(10, a, 'btc', 1, 100, { time: 500 })));
    unwrap(ledger.storeSnapshots([], a, 500));
    expect(ledger.replayRestartFrom(a)).toBeNull();

    const changed = unwrap(ledger.remapAsset(asset('btc').market, asset('wbtc'), new Set([a])));
    expect(changed).toBe(1);
    expect(ledger.replayRestartFrom(a)).toEqual({
      fromTime: 500,
      transactionIndex: 0,
      transactionId: '10',
    });
  });

  it('treats BTC, btcusdt and BTC/USDT on Binance as one market across validation and remap', () => {
    const ledger = new PortfolioLedger(emptyLedgerSnapshot(), context());
    const portfolio = unwrap(ledger.createPortfolio('Main', 'usd'));
    unwrap(ledger.addTransaction(transaction(1, portfolio, 'BTC', 1.0, 100.0, { time: 100 })));
    unwrap(
      ledger.addTransaction(
        transaction(2, portfolio, 'BTC/USDT', 0.5, 150.0, { type: 'sell', time: 200 }),
      ),
    );
    // Deleting the `BTC` buy leaves the `BTC/USDT` sell uncovered.
    expect(ledger.deleteTransaction('1')).toEqual({
      ok: false,
      error: { kind: 'insufficient_holdings', available: 0 },
    });
    // Remapping between aliases of the same market is a no-op.
    expect(
      unwrap(ledger.remapAsset(asset('btcusdt').market, asset('BTC/USDT'), new Set([portfolio]))),
    ).toBe(0);
    // Remapping from any alias moves every spelling of that market.
    expect(
      unwrap(ledger.remapAsset(asset('btcusdt').market, asset('WBTC'), new Set([portfolio]))),
    ).toBe(2);
    expect(
      ledger
        .snapshot()
        .transactions.every((tx) => marketKey(tx.asset.market) === 'BINANCE:WBTCUSDT'),
    ).toBe(true);
  });
});

describe('portfolio ledger suffix replay property', () => {
  const ASSETS = ['btc', 'eth', 'sol'] as const;

  interface GeneratedOp {
    readonly assetKey: (typeof ASSETS)[number];
    readonly action: 'buy' | 'sell' | 'reward' | 'transfer_out';
    readonly qty: number;
    readonly price: number;
    readonly fee: number;
    readonly time: number;
  }

  const opArb: fc.Arbitrary<GeneratedOp> = fc.record({
    assetKey: fc.constantFrom(...ASSETS),
    action: fc.constantFrom('buy', 'sell', 'reward', 'transfer_out'),
    qty: fc.integer({ min: 1, max: 500 }).map((n) => n / 100),
    price: fc.integer({ min: 1, max: 100_000 }).map((n) => n / 100),
    fee: fc.integer({ min: 0, max: 500 }).map((n) => n / 100),
    time: fc.integer({ min: 1, max: 20 }).map((d) => d * 1_000),
  });

  const editArb = fc.oneof(
    fc.record({
      kind: fc.constant('add' as const),
      op: opArb,
    }),
    fc.record({
      kind: fc.constant('edit' as const),
      targetIndex: fc.nat(30),
      newPrice: fc.integer({ min: 1, max: 100_000 }).map((n) => n / 100),
      newFee: fc.integer({ min: 0, max: 500 }).map((n) => n / 100),
      newTime: fc.integer({ min: 1, max: 20 }).map((d) => d * 1_000),
      newQtyDelta: fc.integer({ min: 0, max: 200 }).map((n) => n / 100),
    }),
    fc.record({
      kind: fc.constant('delete' as const),
      targetIndex: fc.nat(30),
    }),
  );

  const quotesArb: fc.Arbitrary<Record<string, PortfolioQuote>> = fc.record({
    [marketKey({ source: 'binance', symbol: 'btc' })]: fc.record({
      price: fc.integer({ min: 1, max: 200_000 }).map((n) => n / 100),
      timestamp: fc.constant(25_000),
    }),
    [marketKey({ source: 'binance', symbol: 'eth' })]: fc.record({
      price: fc.integer({ min: 1, max: 200_000 }).map((n) => n / 100),
      timestamp: fc.constant(25_000),
    }),
    [marketKey({ source: 'binance', symbol: 'sol' })]: fc.record({
      price: fc.integer({ min: 1, max: 200_000 }).map((n) => n / 100),
      timestamp: fc.constant(25_000),
    }),
  });

  it('replaying a ledger from an edited suffix gives the same holdings as a full replay', () => {
    fc.assert(
      fc.property(
        fc.array(opArb, { minLength: 1, maxLength: 25 }),
        fc.array(editArb, { minLength: 1, maxLength: 6 }),
        quotesArb,
        (initialOps, edits, quotes) => {
          const clock = makeClock(1_000);
          const ledger = new PortfolioLedger(emptyLedgerSnapshot(), {
            now: clock,
            mintId: makeIds(),
          });
          const portfolioId = unwrap(ledger.createPortfolio('Prop', 'usd'));
          const portfolioIds = new Set([portfolioId]);

          // Build a valid initial ledger by applying operations that pass ledger validation.
          let nextTxId = 1;
          for (const op of initialOps) {
            const createdAt = clock();
            const tx = transaction(`tx_${nextTxId}`, portfolioId, op.assetKey, op.qty, op.price, {
              type: op.action,
              price: op.action === 'buy' || op.action === 'sell' ? op.price : undefined,
              fee: op.fee,
              time: op.time,
              createdAt,
              updatedAt: createdAt,
            });
            nextTxId += 1;
            ledger.addTransaction(tx);
          }

          for (const edit of edits) {
            // Clear invalidation as if snapshots/checkpoints up to now were materialized.
            unwrap(ledger.storeSnapshots([], portfolioId, 0));
            const beforeOrdered = ledger.orderedTransactions(portfolioIds);

            // Apply one arbitrary edit (add, update, or delete); skip invalid edits.
            if (edit.kind === 'add') {
              const createdAt = clock();
              const tx = transaction(
                `tx_${nextTxId}`,
                portfolioId,
                edit.op.assetKey,
                edit.op.qty,
                edit.op.price,
                {
                  type: edit.op.action,
                  price:
                    edit.op.action === 'buy' || edit.op.action === 'sell'
                      ? edit.op.price
                      : undefined,
                  fee: edit.op.fee,
                  time: edit.op.time,
                  createdAt,
                  updatedAt: createdAt,
                },
              );
              nextTxId += 1;
              const added = ledger.addTransaction(tx);
              if (!added.ok) continue;
            } else if (edit.kind === 'edit') {
              if (beforeOrdered.length === 0) continue;
              const target = beforeOrdered[edit.targetIndex % beforeOrdered.length];
              if (target === undefined) continue;
              const updated: PortfolioTransaction = {
                ...target,
                price:
                  target.type === 'buy' || target.type === 'sell' ? edit.newPrice : target.price,
                fee: edit.newFee,
                time: edit.newTime,
                quantity:
                  target.type === 'buy' || target.type === 'reward'
                    ? target.quantity + edit.newQtyDelta
                    : target.quantity,
                updatedAt: clock(),
              };
              const result = ledger.updateTransaction(updated);
              if (!result.ok) continue;
            } else {
              if (beforeOrdered.length === 0) continue;
              const target = beforeOrdered[edit.targetIndex % beforeOrdered.length];
              if (target === undefined) continue;
              const result = ledger.deleteTransaction(target.id);
              if (!result.ok) continue;
            }

            // Ask the ledger where the replay must restart.
            const restart = ledger.replayRestartFrom(portfolioId);
            expect(restart).not.toBeNull();
            if (restart === null) continue;

            // Compute checkpoint strictly from the pre-edit unaffected prefix (`time < fromTime`).
            const preEditPrefix = beforeOrdered.filter((tx) => tx.time < restart.fromTime);
            const checkpoint = unwrap(replayOrderedTransactions(preEditPrefix));

            // Replay ONLY the post-edit suffix starting at `restart.transactionIndex`.
            const afterOrdered = ledger.orderedTransactions(portfolioIds);
            const postEditSuffix = afterOrdered.slice(restart.transactionIndex);
            const suffixPositions = unwrap(replayOrderedTransactions(postEditSuffix, checkpoint));
            const suffixValued = valuePositions(suffixPositions, quotes, 25_000);

            // Compare against a full replay from scratch of the post-edit ledger.
            const fullValued = unwrap(
              holdingsAndClosed(
                ledger.snapshot().transactions,
                portfolioIds,
                undefined,
                quotes,
                25_000,
              ),
            );

            expect(suffixValued).toEqual(fullValued);
            for (const holding of suffixValued.holdings) {
              expect(holding.price).toBeDefined();
            }
          }
        },
      ),
      // A fixed seed: every run checks the same ledgers, so a failure reproduces.
      { numRuns: 150, seed: 0x4d30_3036 },
    );
  });
});
