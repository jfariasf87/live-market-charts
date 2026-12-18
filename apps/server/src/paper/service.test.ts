// Tests of the paper trading service: orders of every type fill from bus quotes as
// `@md/core/paper` decides, with no browser; a step is committed before it is published; a restart
// fills nothing twice; leases follow the working orders and positions; and every refusal has its
// protocol code.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EntityId, EpochMs, MarketRef } from '@md/protocol/base';
import {
  PAPER_SETTINGS_DEFAULTS,
  type PaperAccount,
  type PaperOrderRequest,
} from '@md/protocol/paper';
import { describe, expect, it } from 'vitest';
import type { PaperRepository } from '../contracts/repositories/paper.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryMarketBus } from '../contracts/testing/market-bus.ts';
import { MemoryPaperRepository } from '../contracts/testing/paper.ts';
import { openDataStore } from '../db/index.ts';
import { createPaperService, type PaperOutcome, type PaperService } from './service.ts';
import { FakeQuotes, quoteOf } from './test/fakes.ts';

const T0: EpochMs = 1_700_000_000_000;
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const ETH: MarketRef = { source: 'binance', symbol: 'ETHUSDT' };

interface Rig {
  readonly clock: ManualClock;
  readonly repo: PaperRepository;
  readonly quotes: FakeQuotes;
  readonly bus: MemoryMarketBus;
  readonly service: PaperService;
  /** Sets the price the quotes service answers and sends it on the bus, stamped now. */
  readonly tick: (market: MarketRef, last: number) => void;
}

function rig(repo: PaperRepository = new MemoryPaperRepository(), start = T0): Rig {
  const clock = new ManualClock(start);
  const quotes = new FakeQuotes();
  const bus = new MemoryMarketBus();
  let next = 0;
  const service = createPaperService({
    paper: repo,
    quotes,
    marketBus: bus,
    clock,
    logger: new RecordingLogger(),
    mintId: () => {
      next += 1;
      return `step-${start}-${next}`;
    },
  });
  service.start();
  const tick = (market: MarketRef, last: number) => {
    const quote = quoteOf(market, last, clock.now());
    quotes.set(quote);
    bus.publish({ type: 'quote', quote });
  };
  return { clock, repo, quotes, bus, service, tick };
}

function value<T>(outcome: PaperOutcome<T>): T {
  if (!outcome.ok) throw new Error(`refused: ${JSON.stringify(outcome.error)}`);
  return outcome.value;
}

function account(service: PaperService, initialBalance = 10_000): PaperAccount {
  return value(service.createAccount({ name: 'Main', currency: 'usd', initialBalance }));
}

function order(overrides: Partial<PaperOrderRequest> = {}): PaperOrderRequest {
  return {
    market: BTC,
    side: 'buy',
    type: 'market',
    quantity: 1,
    timeInForce: 'good_til_canceled',
    ...overrides,
  };
}

function fills(repo: PaperRepository, accountId: EntityId) {
  const page = repo.fills(accountId, { limit: 100 });
  if (!page.ok) throw new Error('fills unreadable');
  return page.value.items;
}

function book(repo: PaperRepository, accountId: EntityId) {
  const read = repo.book(accountId);
  if (!read.ok) throw new Error('book unreadable');
  return read.value;
}

describe('orders fill from quotes, with no browser', () => {
  it('fills a market order at the price asked for when it is placed', async () => {
    const { service, quotes, repo, clock } = rig();
    const main = account(service);
    quotes.set(quoteOf(BTC, 100, clock.now()));
    const placed = value(await service.placeOrder(main.id, order({ quantity: 2 })));
    expect(placed.status).toBe('filled');
    expect(placed.averageFillPrice).toBe(100);
    expect(quotes.requested).toEqual([[BTC]]);
    expect(fills(repo, main.id).map((fill) => [fill.price, fill.quantity])).toEqual([[100, 2]]);
    expect(book(repo, main.id).positions.map((position) => position.signedQuantity)).toEqual([2]);
  });

  it('works a limit order until a quote reaches it, then fills at the better price', async () => {
    const { service, repo, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    const placed = value(
      await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90 })),
    );
    expect(placed.status).toBe('working');
    tick(BTC, 95);
    expect(fills(repo, main.id)).toEqual([]);
    tick(BTC, 89);
    expect(fills(repo, main.id).map((fill) => fill.price)).toEqual([89]);
    expect(book(repo, main.id).openOrders).toEqual([]);
  });

  it('fills a stop order once a quote passes its stop', async () => {
    const { service, repo, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order({ type: 'stop', stopPrice: 110 })));
    tick(BTC, 109);
    expect(fills(repo, main.id)).toEqual([]);
    tick(BTC, 111);
    expect(fills(repo, main.id).map((fill) => fill.price)).toEqual([111]);
  });

  it('triggers a stop-limit order, keeps it triggered, and fills it at its limit', async () => {
    const { service, repo, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    const placed = value(
      await service.placeOrder(
        main.id,
        order({ type: 'stop_limit', stopPrice: 110, limitPrice: 108 }),
      ),
    );
    tick(BTC, 111);
    const [triggered] = book(repo, main.id).openOrders;
    expect(triggered?.id).toBe(placed.id);
    expect(triggered?.stopTriggered).toBe(true);
    expect(fills(repo, main.id)).toEqual([]);
    tick(BTC, 107);
    expect(fills(repo, main.id).map((fill) => fill.price)).toEqual([107]);
  });

  it('arms the brackets of a filled entry and closes the position at the take profit', async () => {
    const { service, repo, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(
      await service.placeOrder(
        main.id,
        order({ type: 'limit', limitPrice: 95, takeProfit: 120, stopLoss: 90 }),
      ),
    );
    expect(book(repo, main.id).openOrders.map((each) => each.status)).toEqual([
      'pending_submission',
      'pending_submission',
      'working',
    ]);
    tick(BTC, 94);
    expect(book(repo, main.id).openOrders.map((each) => [each.role, each.status])).toEqual([
      ['stop_loss', 'working'],
      ['take_profit', 'working'],
    ]);
    tick(BTC, 121);
    const after = book(repo, main.id);
    expect(after.positions).toEqual([]);
    expect(after.openOrders).toEqual([]);
    expect(after.account.realizedPnl).toBe(121 - 94);
  });

  it('ignores a quote older than the one it holds', async () => {
    const { service, repo, bus, clock, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90 })));
    bus.publish({ type: 'quote', quote: quoteOf(BTC, 80, clock.now() - 1_000) });
    expect(fills(repo, main.id)).toEqual([]);
  });

  it('leaves orders alone while the market is closed', async () => {
    const { service, repo, bus, clock, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90 })));
    await clock.advance(1_000);
    bus.publish({
      type: 'quote',
      quote: { market: BTC, freshness: 'market_closed', last: 80, time: clock.now() },
    });
    expect(fills(repo, main.id)).toEqual([]);
  });
});

describe('a step is committed before it is published', () => {
  it('leaves an order working, and fills it once, when its fill could not be saved', async () => {
    const repo = new MemoryPaperRepository();
    const { service, tick } = rig(repo);
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90 })));
    repo.fault = 'failed';
    tick(BTC, 89);
    repo.fault = undefined;
    expect(fills(repo, main.id)).toEqual([]);
    expect(book(repo, main.id).openOrders.map((each) => each.status)).toEqual(['working']);
    tick(BTC, 88);
    tick(BTC, 87);
    expect(fills(repo, main.id).map((fill) => fill.price)).toEqual([88]);
  });

  it('keeps watching a market until the step that ends its last order is saved', async () => {
    const repo = new MemoryPaperRepository();
    const { service, quotes, tick } = rig(repo);
    const main = account(service);
    tick(BTC, 100);
    const placed = value(
      await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90 })),
    );
    expect(quotes.leased()).toEqual(['BINANCE:BTCUSDT']);
    repo.fault = 'failed';
    const refused = service.cancelOrder(main.id, placed.id);
    expect(refused.ok ? 'saved' : refused.error.code).toBe('storage_unavailable');
    expect(quotes.leased()).toEqual(['BINANCE:BTCUSDT']);
    repo.fault = undefined;
    value(service.cancelOrder(main.id, placed.id));
    expect(quotes.leased()).toEqual([]);
  });

  it('answers with nothing saved when the order could not be saved', async () => {
    const repo = new MemoryPaperRepository();
    const { service, quotes, tick } = rig(repo);
    const main = account(service);
    tick(BTC, 100);
    repo.fault = 'failed';
    const refused = await service.placeOrder(main.id, order());
    repo.fault = undefined;
    expect(refused.ok ? 'saved' : refused.error.code).toBe('storage_unavailable');
    expect(book(repo, main.id).positions).toEqual([]);
    expect(quotes.leased()).toEqual([]);
  });
});

describe('a restart fills nothing twice', () => {
  it('reads the book again, and a filled order stays filled', async () => {
    const repo = new MemoryPaperRepository();
    const first = rig(repo);
    const main = account(first.service);
    first.tick(BTC, 100);
    value(await first.service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90 })));
    value(await first.service.placeOrder(main.id, order({ type: 'limit', limitPrice: 80 })));
    first.tick(BTC, 89);
    first.service.stop();
    expect(first.quotes.leased()).toEqual([]);

    const second = rig(repo, T0 + 60_000);
    expect(second.quotes.leased()).toEqual(['BINANCE:BTCUSDT']);
    second.tick(BTC, 85);
    expect(fills(repo, main.id).map((fill) => fill.price)).toEqual([89]);
    second.tick(BTC, 79);
    expect(fills(repo, main.id).map((fill) => fill.price)).toEqual([79, 89]);
  });

  it('keeps the orders and the fills in the data store across a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-paper-'));
    try {
      const path = join(dir, 'data.sqlite');
      const logger = new RecordingLogger();
      const open = () => {
        const opened = openDataStore(path, logger);
        if (!opened.ok) throw new Error(`store did not open: ${opened.error.kind}`);
        return opened.store;
      };
      const before = open();
      const first = rig(before.paper);
      const main = account(first.service);
      first.tick(BTC, 100);
      value(await first.service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90 })));
      first.tick(BTC, 89);
      first.service.stop();
      before.close();

      const after = open();
      const second = rig(after.paper, T0 + 60_000);
      second.tick(BTC, 70);
      expect(fills(after.paper, main.id).map((fill) => fill.price)).toEqual([89]);
      expect(book(after.paper, main.id).positions.map((each) => each.signedQuantity)).toEqual([1]);
      second.service.stop();
      after.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('stopping and starting', () => {
  it('hears no quote once stopped: nothing is subscribed and nothing fills', async () => {
    const { service, repo, quotes, bus, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90 })));
    expect(bus.quoteDemand()).toEqual([BTC]);
    service.stop();
    expect([bus.quoteDemand(), quotes.leased()]).toEqual([[], []]);
    tick(BTC, 80);
    expect(fills(repo, main.id)).toEqual([]);
  });

  it('reads the books afresh when started again, and fills from there', async () => {
    const { service, repo, bus, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90 })));
    service.stop();
    service.start();
    expect(bus.quoteDemand()).toEqual([BTC]);
    tick(BTC, 89);
    expect(fills(repo, main.id).map((fill) => fill.price)).toEqual([89]);
  });
});

describe('leases follow the working orders and the positions', () => {
  it('watches a held position, and lets the market go once it is closed', async () => {
    const { service, quotes, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order()));
    expect(quotes.leased()).toEqual(['BINANCE:BTCUSDT']);
    const closed = value(await service.closePosition(main.id, { market: BTC, reverse: false }));
    expect([closed.side, closed.type, closed.status]).toEqual(['sell', 'market', 'filled']);
    expect(quotes.leased()).toEqual([]);
  });

  it('values open positions at the latest quote', async () => {
    const { service, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order({ quantity: 2 })));
    tick(BTC, 110);
    const state = value(service.account(main.id));
    expect(state.positions.map((each) => [each.markPrice, each.unrealizedPnl])).toEqual([
      [110, 20],
    ]);
    expect(state.metrics.equity).toBe(10_020);
  });
});

describe('orders, positions and accounts', () => {
  it('edits a working order, which then fills at its new price', async () => {
    const { service, repo, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    const placed = value(
      await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90 })),
    );
    const edited = value(service.modifyOrder(main.id, placed.id, { limitPrice: 95, quantity: 3 }));
    expect([edited.limitPrice, edited.quantity, edited.status]).toEqual([95, 3, 'working']);
    tick(BTC, 94);
    expect(fills(repo, main.id).map((fill) => [fill.price, fill.quantity])).toEqual([[94, 3]]);
  });

  it('cancels a working order and its brackets', async () => {
    const { service, repo, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    const placed = value(
      await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90, takeProfit: 99 })),
    );
    const canceled = value(service.cancelOrder(main.id, placed.id));
    expect(canceled.status).toBe('canceled');
    expect(book(repo, main.id).openOrders).toEqual([]);
    tick(BTC, 80);
    expect(fills(repo, main.id)).toEqual([]);
  });

  it('reverses a position with twice its size', async () => {
    const { service, repo, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order({ quantity: 2 })));
    const reversed = value(await service.closePosition(main.id, { market: BTC, reverse: true }));
    expect(reversed.quantity).toBe(4);
    expect(book(repo, main.id).positions.map((each) => each.signedQuantity)).toEqual([-2]);
  });

  it('resets an account: every order, fill and position goes, the name stays', async () => {
    const { service, repo, quotes, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order()));
    value(await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 50 })));
    const current = book(repo, main.id).account;
    const state = value(
      service.resetAccount(main.id, {
        revision: current.revision,
        currency: 'usdt',
        initialBalance: 5_000,
      }),
    );
    expect(state.account.name).toBe('Main');
    expect([state.account.currency, state.account.cashBalance]).toEqual(['usdt', 5_000]);
    expect([state.positions, state.openOrders]).toEqual([[], []]);
    expect(fills(repo, main.id)).toEqual([]);
    expect(quotes.leased()).toEqual([]);
  });

  it('renames an account at its revision', () => {
    const { service } = rig();
    const main = account(service);
    const renamed = value(service.updateAccount(main.id, { revision: 0, name: 'Swing' }));
    expect([renamed.name, renamed.revision]).toEqual(['Swing', 1]);
  });

  it('deletes an account, and the one left is selected', async () => {
    const { service, repo, quotes, tick } = rig();
    const first = account(service);
    const second = account(service);
    expect(service.accounts().selectedId).toBe(second.id);
    tick(BTC, 100);
    value(await service.placeOrder(second.id, order()));
    value(service.removeAccount(second.id, book(repo, second.id).account.revision));
    expect(service.accounts()).toEqual({ accounts: [first], selectedId: first.id });
    expect(quotes.leased()).toEqual([]);
  });

  it('selects an account', () => {
    const { service } = rig();
    const first = account(service);
    account(service);
    expect(value(service.selectAccount(first.id)).selectedId).toBe(first.id);
  });
});

describe('refusals, by their protocol codes', () => {
  function code<T>(outcome: PaperOutcome<T>): string {
    return outcome.ok ? 'accepted' : outcome.error.code;
  }

  it('refuses a market no account currency settles', async () => {
    const { service } = rig();
    const main = account(service);
    const refused = await service.placeOrder(
      main.id,
      order({ market: { source: 'binance', symbol: 'ETHBTC' } }),
    );
    expect(code(refused)).toBe('paper_unsupported_market');
  });

  it('refuses a quantity below the minimum and a price off the tick, saving nothing', async () => {
    const { service, repo, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    expect(code(await service.placeOrder(main.id, order({ quantity: 0.000_000_001 })))).toBe(
      'paper_invalid_quantity',
    );
    expect(
      code(await service.placeOrder(main.id, order({ type: 'limit', limitPrice: 90.000_000_001 }))),
    ).toBe('paper_invalid_price');
    const history = repo.orders(main.id, { limit: 10 });
    expect(history.ok ? history.value.items : 'unreadable').toEqual([]);
  });

  it('refuses a euro pair in a dollar account', async () => {
    const { service, tick } = rig();
    const main = account(service);
    const euro: MarketRef = { source: 'binance', symbol: 'BTCEUR' };
    tick(euro, 90);
    expect(code(await service.placeOrder(main.id, order({ market: euro })))).toBe(
      'paper_unsupported_currency',
    );
  });

  it('keeps an order refused for its funds in the history as rejected', async () => {
    const { service, repo, tick } = rig();
    const main = account(service, 1_000);
    tick(BTC, 100);
    const refused = await service.placeOrder(main.id, order({ quantity: 20 }));
    expect(code(refused)).toBe('paper_insufficient_funds');
    const history = repo.orders(main.id, { limit: 10 });
    const statuses = history.ok ? history.value.items.map((each) => each.status) : [];
    expect(statuses).toEqual(['rejected']);
  });

  it('refuses a market order without a price, and with a stale one', async () => {
    const { service, quotes, clock } = rig();
    const main = account(service);
    expect(code(await service.placeOrder(main.id, order()))).toBe('paper_no_market_data');
    quotes.set(quoteOf(ETH, 2_000, clock.now() - 60_000));
    expect(code(await service.placeOrder(main.id, order({ market: ETH })))).toBe(
      'paper_stale_market_data',
    );
  });

  it('refuses to change an order that has finished, and one that never was', async () => {
    const { service, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    const filled = value(await service.placeOrder(main.id, order()));
    expect(code(service.modifyOrder(main.id, filled.id, { quantity: 2 }))).toBe(
      'paper_order_not_modifiable',
    );
    expect(code(service.cancelOrder(main.id, filled.id))).toBe('paper_order_not_modifiable');
    expect(code(service.cancelOrder(main.id, 'missing'))).toBe('not_found');
  });

  it('refuses a write based on an older revision, saying the one held', async () => {
    const { service, tick } = rig();
    const main = account(service);
    tick(BTC, 100);
    value(await service.placeOrder(main.id, order()));
    const refused = service.updateAccount(main.id, { revision: 0, name: 'Old' });
    expect(refused.ok ? undefined : refused.error).toEqual({
      code: 'revision_conflict',
      revision: 1,
    });
    expect(code(service.removeAccount(main.id, 0))).toBe('revision_conflict');
  });

  it('refuses an account that does not exist, and a position that is not held', async () => {
    const { service } = rig();
    const main = account(service);
    expect(code(service.account('missing'))).toBe('not_found');
    expect(code(await service.placeOrder('missing', order()))).toBe('not_found');
    expect(code(await service.closePosition(main.id, { market: BTC, reverse: false }))).toBe(
      'not_found',
    );
  });

  it('saves no step whose data disagree with each other', async () => {
    const repo = new MemoryPaperRepository();
    const { service, tick } = rig(repo);
    const created = repo.createAccount({
      name: 'Broken',
      currency: 'usd',
      initialBalance: 1_000,
      cashBalance: 1_000,
      realizedPnl: 0,
      settings: {
        ...PAPER_SETTINGS_DEFAULTS,
        leverage: { ...PAPER_SETTINGS_DEFAULTS.leverage, stocks: 0 },
      },
      createdAt: T0,
    });
    if (!created.ok) throw new Error('not created');
    tick(BTC, 100);
    expect(code(await service.placeOrder(created.value.id, order()))).toBe('internal_error');
    expect(fills(repo, created.value.id)).toEqual([]);
  });

  it('refuses an account without a balance', () => {
    const { service } = rig();
    expect(code(service.createAccount({ currency: 'usd', initialBalance: Number.NaN }))).toBe(
      'paper_invalid_quantity',
    );
  });
});
