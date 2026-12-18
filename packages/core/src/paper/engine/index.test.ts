// Ported from DegenView src/model/paper/engine.rs (GPL-3.0-only).
import type { EntityId } from '@md/protocol/base';
import {
  PAPER_SETTINGS_DEFAULTS,
  type PaperAccountSettings,
  PaperAccountState,
  PaperOrder,
  type PaperOrderType,
} from '@md/protocol/paper';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createChartInstrument,
  createEmptyState,
  createSequentialIdGenerator,
  type EngineOrderRequest,
  type EngineResult,
  GLOBAL_ID_BASE,
  instrumentKey,
  isOrderWorking,
  LEGACY_ID_LIMIT,
  type PaperEngineContext,
  type PaperEngineState,
  type PaperInstrument,
  type PaperQuote,
  toEngineOrderRequest,
  toProtocolAccountState,
} from '../types/index.ts';
import {
  cancelOrder,
  closePosition,
  computeAccountMetrics,
  createAccount,
  decimalPlaces,
  deleteAccount,
  modifyOrder,
  onGrid,
  onQuote,
  placeOrder,
  processQuote,
  reset,
  selectAccount,
  updateAccount,
  validateStep,
} from './index.ts';

function unwrap<T>(result: EngineResult<T>): { state: PaperEngineState; value: T } {
  if (!result.ok) {
    throw new Error(`Expected ok result, got ${result.error.kind}: ${result.error.message}`);
  }
  return { state: result.state, value: result.value };
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

const BASE_TIME = 1_763_700_000_000;

function makeClockCtx(
  state?: PaperEngineState,
  now = BASE_TIME,
): { ctx: PaperEngineContext; setNow: (next: number) => void } {
  let currentNow = now;
  const nextId = createSequentialIdGenerator(state);
  const ctx: PaperEngineContext = {
    get now() {
      return currentNow;
    },
    nextId,
  };
  return {
    ctx,
    setNow: (next: number) => {
      currentNow = next;
    },
  };
}

function instrument(symbol: string): PaperInstrument {
  return createChartInstrument(symbol, symbol, 'binance');
}

function quote(key: string, last: number, timestamp = BASE_TIME): PaperQuote {
  return {
    instrumentKey: key,
    bid: last - 0.5,
    ask: last + 0.5,
    last,
    timestamp,
    isMarketOpen: true,
  };
}

function request(
  accountId: EntityId,
  type: PaperOrderType,
  quantity: number,
  overrides: Partial<EngineOrderRequest> = {},
): EngineOrderRequest {
  return {
    accountId,
    instrument: instrument('BTCUSDT'),
    side: 'buy',
    type,
    quantity,
    limitPrice: type === 'limit' ? 100.0 : undefined,
    stopPrice: undefined,
    timeInForce: 'good_til_canceled',
    takeProfit: undefined,
    stopLoss: undefined,
    ...overrides,
  };
}

function engineWithAccount(): {
  state: PaperEngineState;
  accountId: EntityId;
  ctx: PaperEngineContext;
  setNow: (next: number) => void;
} {
  const { ctx, setNow } = makeClockCtx();
  const created = unwrap(
    createAccount(
      createEmptyState(),
      {
        name: 'Test',
        currency: 'usd',
        initialBalance: 100_000.0,
        settings: PAPER_SETTINGS_DEFAULTS,
      },
      ctx,
    ),
  );
  return { state: created.state, accountId: created.value, ctx, setNow };
}

function smallEngine(
  balance: number,
  settings: PaperAccountSettings = PAPER_SETTINGS_DEFAULTS,
): {
  state: PaperEngineState;
  accountId: EntityId;
  ctx: PaperEngineContext;
  setNow: (next: number) => void;
} {
  const { ctx, setNow } = makeClockCtx();
  const created = unwrap(
    createAccount(
      createEmptyState(),
      {
        name: 'Small',
        currency: 'usd',
        initialBalance: balance,
        settings,
      },
      ctx,
    ),
  );
  return { state: created.state, accountId: created.value, ctx, setNow };
}

function findOrder(state: PaperEngineState, id: EntityId): PaperOrder {
  return must(
    state.orders.find((order) => order.id === id),
    `order ${id}`,
  );
}

function sellLimit(accountId: EntityId, quantity: number): EngineOrderRequest {
  return request(accountId, 'limit', quantity, {
    side: 'sell',
    limitPrice: 200.0,
  });
}

function bracketedBuy(accountId: EntityId, quantity: number): EngineOrderRequest {
  return request(accountId, 'market', quantity, {
    takeProfit: 120.0,
    stopLoss: 50.0,
  });
}

function workingProtection(state: PaperEngineState): readonly PaperOrder[] {
  return state.orders.filter((order) => order.role !== 'entry' && isOrderWorking(order.status));
}

// MARK: Ported step_tests (1 test)

describe('paper/engine step_tests (ported from DegenView model/paper/engine.rs)', () => {
  it('a_large_price_on_a_tiny_tick_is_on_the_tick', () => {
    for (const price of [83_105.43, 118_150.99, 67_432.19]) {
      expect(validateStep(price, 0.000_000_01, true), `${price}`).toBeUndefined();
    }
    expect(validateStep(83_105.000_000_001, 0.000_000_01, true)?.kind).toBe('invalid_price');
    expect(validateStep(0.0015, 0.001, false)?.kind).toBe('invalid_quantity');
    expect(validateStep(0.5, 0.000_000_01, false)).toBeUndefined();
  });
});

// MARK: Ported engine tests (17 tests)

describe('paper/engine tests (ported from DegenView model/paper/engine.rs)', () => {
  it('counter_ignores_ids_that_arrived_from_another_mac', () => {
    const { state } = engineWithAccount();
    const taggedId = (GLOBAL_ID_BASE | (7n << 24n) | 3n).toString();
    const firstAccount = must(state.accounts[0], 'first account');
    const syncedState: PaperEngineState = {
      ...state,
      accounts: [{ ...firstAccount, id: taggedId }, ...state.accounts.slice(1)],
    };
    const { ctx } = makeClockCtx(syncedState);
    const local = unwrap(
      createAccount(
        syncedState,
        {
          name: 'Local',
          currency: 'usd',
          initialBalance: 1_000.0,
          settings: PAPER_SETTINGS_DEFAULTS,
        },
        ctx,
      ),
    ).value;
    expect(Number(local)).toBeLessThan(LEGACY_ID_LIMIT);
  });

  it('market_order_fills_at_quote_price', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const { state: s2, value: orderId } = unwrap(
      placeOrder(s1, request(accountId, 'market', 1.0), ctx),
    );

    const order = findOrder(s2, orderId);
    expect(order.status).toBe('filled');
    expect(order.filledQuantity).toBe(1.0);
    expect(order.averageFillPrice).toBe(100.5); // ask, not last
    const position = must(
      s2.positions.find((p) => instrumentKey(p.instrument.market) === 'Binance:BTCUSDT'),
      'BTCUSDT position',
    );
    expect(position.signedQuantity).toBe(1.0);
  });

  it('limit_order_waits_for_a_crossing_price', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 110.0), ctx)).state;
    // Buy limit at 100; executable 110.5 is above the limit -> no fill.
    const { state: s2, value: orderId } = unwrap(
      placeOrder(s1, request(accountId, 'limit', 1.0), ctx),
    );
    expect(findOrder(s2, orderId).status).toBe('working');

    // Price drops to 99 -> executable 99.5 crosses the buy limit -> fills at 99.5.
    const s3 = unwrap(processQuote(s2, quote('Binance:BTCUSDT', 99.0), ctx)).state;
    const order = findOrder(s3, orderId);
    expect(order.status).toBe('filled');
    expect(order.averageFillPrice).toBe(99.5);
  });

  it('buy_then_sell_realizes_pnl', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const s2 = unwrap(placeOrder(s1, request(accountId, 'market', 2.0), ctx)).state;
    const s3 = unwrap(processQuote(s2, quote('Binance:BTCUSDT', 150.0), ctx)).state;
    const s4 = unwrap(
      placeOrder(s3, request(accountId, 'market', 1.0, { side: 'sell' }), ctx),
    ).state;

    const account = must(
      s4.accounts.find((a) => a.id === accountId),
      'account',
    );
    // Sold 1 at bid 149.5 (entry avg 100.5) -> gross 49.0, no commission.
    expect(Math.abs(account.realizedPnl - 49.0)).toBeLessThan(1e-9);
    const position = must(
      s4.positions.find((p) => instrumentKey(p.instrument.market) === 'Binance:BTCUSDT'),
      'position',
    );
    expect(position.signedQuantity).toBe(1.0);
  });

  it('insufficient_funds_rejects_the_order', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const result = placeOrder(s1, request(accountId, 'market', 10_000.0), ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('insufficient_funds');
      const next = must(result.state, 'candidate state on acceptance rejection');
      expect(next.orders.length === 0 || next.orders[0]?.status === 'rejected').toBe(true);
    }
  });

  it('cancel_only_works_on_a_live_order', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 110.0), ctx)).state;
    const { state: s2, value: orderId } = unwrap(
      placeOrder(s1, request(accountId, 'limit', 1.0), ctx),
    );
    const s3 = unwrap(cancelOrder(s2, orderId, ctx)).state;
    expect(findOrder(s3, orderId).status).toBe('canceled');
    const secondCancel = cancelOrder(s3, orderId, ctx);
    expect(secondCancel.ok).toBe(false);
    if (!secondCancel.ok) {
      expect(secondCancel.error.kind).toBe('invalid_transition');
    }
  });

  it('market_order_without_a_quote_is_rejected', () => {
    const { state, accountId, ctx } = engineWithAccount();
    const result = placeOrder(state, request(accountId, 'market', 1.0), ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('no_market_data');
    }
  });

  it('a_modification_cannot_grow_an_order_past_the_funds', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 110.0), ctx)).state;
    const { state: s2, value: id } = unwrap(placeOrder(s1, request(accountId, 'limit', 1.0), ctx));
    const result = modifyOrder(s2, id, { quantity: 2_000.0 }, ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('insufficient_funds');
    }
    // Rust reads the engine after the refusal; here that is the state the refusal leaves behind.
    const after = settle(result, s2);
    expect(findOrder(after, id).quantity).toBe(1.0);
    expect(findOrder(after, id).reservedMargin).toBe(100.0);
    // A modification that still fits goes through, and is not charged against itself.
    const s3 = unwrap(modifyOrder(s2, id, { quantity: 1_000.0 }, ctx)).state;
    expect(findOrder(s3, id).reservedMargin).toBe(100_000.0);
  });

  it('exits_beyond_the_position_reserve_margin_for_the_short_they_could_open', () => {
    const { state: s0, accountId, ctx } = smallEngine(1_000.0);
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const s2 = unwrap(placeOrder(s1, request(accountId, 'market', 5.0), ctx)).state;
    const { state: s3, value: first } = unwrap(placeOrder(s2, sellLimit(accountId, 5.0), ctx));
    expect(findOrder(s3, first).reservedMargin).toBe(0.0);
    // The position is already spoken for by the first exit, so a second one opens a short.
    const second = placeOrder(s3, sellLimit(accountId, 5.0), ctx);
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.error.kind).toBe('insufficient_funds');
    }
  });

  it('overlapping_exits_on_a_funded_account_each_reserve_what_they_could_open', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const s2 = unwrap(placeOrder(s1, request(accountId, 'market', 1.0), ctx)).state;
    const { state: s3, value: first } = unwrap(placeOrder(s2, sellLimit(accountId, 1.0), ctx));
    const { state: s4, value: second } = unwrap(placeOrder(s3, sellLimit(accountId, 1.0), ctx));
    const { state: s5, value: third } = unwrap(placeOrder(s4, sellLimit(accountId, 1.0), ctx));
    expect(findOrder(s5, first).reservedMargin).toBe(0.0);
    expect(findOrder(s5, second).reservedMargin).toBe(200.0);
    expect(findOrder(s5, third).reservedMargin).toBe(200.0);
  });

  it('a_fill_that_gaps_past_the_reserved_price_is_refused', () => {
    const { state: s0, accountId, ctx } = smallEngine(1_000.0);
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const { state: s2, value: id } = unwrap(
      placeOrder(s1, request(accountId, 'stop', 9.0, { stopPrice: 101.0 }), ctx),
    );
    expect(findOrder(s2, id).status).toBe('working');

    // The stop reserved 9 x 101; the market gaps to 200.5 and the fill would cost twice that.
    const s3 = unwrap(processQuote(s2, quote('Binance:BTCUSDT', 200.0), ctx)).state;
    const order = findOrder(s3, id);
    expect(order.status).toBe('rejected');
    expect(order.rejectionReason).toBeDefined();
    expect(s3.positions).toEqual([]);
    expect(s3.orderEvents.some((event) => event.orderId === id && event.kind === 'rejected')).toBe(
      true,
    );
  });

  it('commission_counts_toward_the_funds_an_opening_order_needs', () => {
    const settings: PaperAccountSettings = {
      ...PAPER_SETTINGS_DEFAULTS,
      commission: { kind: 'fixed_per_order', value: 50.0 },
    };
    const { state: s0, accountId, ctx } = smallEngine(1_000.0, settings);
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    // 9.9 x 100.5 = 994.95 fits 1,000 alone; with the 50 fee it does not.
    const result = placeOrder(s1, request(accountId, 'market', 9.9), ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('insufficient_funds');
    }
  });

  it('closing_is_never_refused_for_its_commission', () => {
    const settings: PaperAccountSettings = {
      ...PAPER_SETTINGS_DEFAULTS,
      commission: { kind: 'fixed_per_order', value: 50.0 },
    };
    const { state: s0, accountId, ctx } = smallEngine(1_000.0, settings);
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const s2 = unwrap(placeOrder(s1, request(accountId, 'market', 9.0), ctx)).state;
    const s3 = unwrap(
      placeOrder(s2, request(accountId, 'market', 9.0, { side: 'sell' }), ctx),
    ).state;
    expect(s3.positions).toEqual([]);
  });

  it('reversing_a_position_cancels_the_protection_that_would_now_add_to_it', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const s2 = unwrap(placeOrder(s1, bracketedBuy(accountId, 1.0), ctx)).state;
    expect(workingProtection(s2)).toHaveLength(2);

    const s3 = unwrap(
      placeOrder(s2, request(accountId, 'market', 2.0, { side: 'sell' }), ctx),
    ).state;
    expect(s3.positions[0]?.signedQuantity).toBe(-1.0);
    expect(workingProtection(s3)).toEqual([]);
    const canceled = s3.orderEvents.filter(
      (event) => event.kind === 'canceled' && event.message.includes('reversed'),
    ).length;
    expect(canceled).toBe(2);
  });

  it('a_take_profit_fill_audits_the_cancel_of_its_stop', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const s2 = unwrap(placeOrder(s1, bracketedBuy(accountId, 1.0), ctx)).state;
    const stop = must(
      s2.orders.find((order) => order.role === 'stop_loss'),
      'stop_loss order',
    ).id;

    const s3 = unwrap(processQuote(s2, quote('Binance:BTCUSDT', 125.0), ctx)).state;
    expect(s3.positions).toEqual([]);
    expect(findOrder(s3, stop).status).toBe('canceled');
    expect(
      s3.orderEvents.some((event) => event.orderId === stop && event.kind === 'canceled'),
    ).toBe(true);
  });

  it('a_partial_close_shrinks_protection_to_what_is_left', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const s2 = unwrap(placeOrder(s1, bracketedBuy(accountId, 2.0), ctx)).state;
    const s3 = unwrap(
      placeOrder(s2, request(accountId, 'market', 1.0, { side: 'sell' }), ctx),
    ).state;
    const protection = workingProtection(s3);
    expect(protection).toHaveLength(2);
    expect(protection.every((order) => order.quantity === 1.0)).toBe(true);
  });

  it('an_entry_that_only_reduces_arms_no_protection', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const s2 = unwrap(placeOrder(s1, request(accountId, 'market', 1.0), ctx)).state;
    const s3 = unwrap(
      placeOrder(
        s2,
        request(accountId, 'market', 1.0, {
          side: 'sell',
          takeProfit: 90.0,
          stopLoss: 150.0,
        }),
        ctx,
      ),
    ).state;
    expect(s3.positions).toEqual([]);
    expect(workingProtection(s3)).toEqual([]);
  });
});

// MARK: Additional engine behaviour and contract coverage

describe('paper/engine contract and edge cases', () => {
  /** A buy limit at 100 resting under a 110 market, with a take profit at 120 and a stop at 90. */
  function restingBracketedEntry() {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 110.0), ctx)).state;
    const { state, value: entry } = unwrap(
      placeOrder(s1, request(accountId, 'limit', 1.0, { takeProfit: 120.0, stopLoss: 90.0 }), ctx),
    );
    const bracketsOf = (next: PaperEngineState) =>
      next.orders.filter((order) => order.parentOrderId === entry);
    return { state, accountId, ctx, entry, bracketsOf };
  }

  function openOrders(state: PaperEngineState, accountId: EntityId): readonly PaperOrder[] {
    const view = must(
      toProtocolAccountState(state, accountId, computeAccountMetrics(state, accountId)),
      'account state',
    );
    return PaperAccountState.parse(view).openOrders;
  }

  it('lists the take profit and stop loss of a resting entry as pending protocol orders', () => {
    const { state, accountId, entry, bracketsOf } = restingBracketedEntry();
    const open = openOrders(state, accountId);
    const pending = open.filter((order) => order.status === 'pending_submission');
    expect(pending).toHaveLength(2);
    for (const order of pending) {
      expect(PaperOrder.parse(order)).toEqual(order);
    }
    const takeProfit = must(
      pending.find((order) => order.role === 'take_profit'),
      'take profit',
    );
    const stopLoss = must(
      pending.find((order) => order.role === 'stop_loss'),
      'stop loss',
    );
    expect(takeProfit).toMatchObject({ type: 'limit', limitPrice: 120, side: 'sell', quantity: 1 });
    expect(stopLoss).toMatchObject({ type: 'stop', stopPrice: 90, side: 'sell', quantity: 1 });
    expect(takeProfit.parentOrderId).toBe(entry);
    expect(stopLoss.parentOrderId).toBe(entry);
    expect(takeProfit.ocoGroupId).toBe(stopLoss.ocoGroupId);
    // Pending exits hold no margin and are not traded: only the entry's reservation counts.
    expect(computeAccountMetrics(state, accountId).ordersMargin).toBe(100);
    expect(bracketsOf(state)).toHaveLength(2);
    expect(workingProtection(state)).toEqual([]);
  });

  it('arms the pending brackets when the entry fills, and the OCO link then works', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 110.0), ctx)).state;
    // A long already held, so the bracket's fill leaves a position and only OCO cancels its twin.
    const s2 = unwrap(placeOrder(s1, request(accountId, 'market', 1.0), ctx)).state;
    const { state: s3, value: entry } = unwrap(
      placeOrder(s2, request(accountId, 'limit', 1.0, { takeProfit: 120.0, stopLoss: 90.0 }), ctx),
    );
    const s4 = unwrap(processQuote(s3, quote('Binance:BTCUSDT', 99.0), ctx)).state;
    expect(findOrder(s4, entry).status).toBe('filled');
    const armed = workingProtection(s4);
    expect(armed).toHaveLength(2);
    expect(armed.every((order) => order.parentOrderId === entry && order.quantity === 1)).toBe(
      true,
    );
    expect(
      s4.orderEvents.filter(
        (event) => event.kind === 'accepted' && event.message.endsWith('protection activated'),
      ),
    ).toHaveLength(2);

    const stop = must(
      armed.find((order) => order.role === 'stop_loss'),
      'stop loss',
    );
    const s5 = unwrap(processQuote(s4, quote('Binance:BTCUSDT', 125.0), ctx)).state;
    expect(s5.positions[0]?.signedQuantity).toBe(1.0);
    expect(findOrder(s5, stop.id).status).toBe('canceled');
    expect(
      s5.orderEvents.some(
        (event) => event.orderId === stop.id && event.message === 'PAPER OCO counterpart canceled',
      ),
    ).toBe(true);
  });

  it('cancels the pending brackets with an entry that is canceled or rejected', () => {
    const { state, accountId, ctx, entry, bracketsOf } = restingBracketedEntry();
    const canceled = unwrap(cancelOrder(state, entry, ctx)).state;
    expect(bracketsOf(canceled).map((order) => order.status)).toEqual(['canceled', 'canceled']);
    expect(openOrders(canceled, accountId)).toEqual([]);

    // A stop entry that gaps past its reservation is rejected, and its exits go with it.
    const { state: s0, accountId: small, ctx: smallCtx } = smallEngine(1_000.0);
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), smallCtx)).state;
    const { state: s2, value: stopEntry } = unwrap(
      placeOrder(
        s1,
        request(small, 'stop', 9.0, { stopPrice: 101.0, takeProfit: 300.0, stopLoss: 95.0 }),
        smallCtx,
      ),
    );
    const s3 = unwrap(processQuote(s2, quote('Binance:BTCUSDT', 200.0), smallCtx)).state;
    expect(findOrder(s3, stopEntry).status).toBe('rejected');
    expect(
      s3.orders.filter((order) => order.parentOrderId === stopEntry).map((order) => order.status),
    ).toEqual(['canceled', 'canceled']);
    expect(openOrders(s3, small)).toEqual([]);
  });

  it('resizes the pending brackets with their entry', () => {
    const { state, ctx, entry, bracketsOf } = restingBracketedEntry();
    const grown = unwrap(modifyOrder(state, entry, { quantity: 3.0 }, ctx)).state;
    expect(bracketsOf(grown).map((order) => order.quantity)).toEqual([3, 3]);
    const shrunk = unwrap(modifyOrder(grown, entry, { quantity: 2.0 }, ctx)).state;
    expect(bracketsOf(shrunk).map((order) => order.quantity)).toEqual([2, 2]);
    expect(
      shrunk.orderEvents.filter(
        (event) =>
          event.kind === 'modified' && event.message.startsWith('PAPER protection resized'),
      ),
    ).toHaveLength(4);
  });

  it('places a protocol order on the account the route names, not the selected one', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const { state: s1, value: selected } = unwrap(
      createAccount(s0, { name: 'Other', currency: 'usd', initialBalance: 1_000 }, ctx),
    );
    expect(s1.selectedAccountId).toBe(selected);
    const btc = instrument('BTCUSDT');
    const s2 = unwrap(processQuote(s1, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const body = {
      market: btc.market,
      side: 'buy',
      type: 'limit',
      quantity: 1,
      limitPrice: 90,
      timeInForce: 'good_til_canceled',
    } as const;
    const { state: s3, value: id } = unwrap(
      placeOrder(s2, toEngineOrderRequest(accountId, body, btc), ctx),
    );
    expect(findOrder(s3, id).accountId).toBe(accountId);
  });

  it('writes a crypto tick and increment in full in validation messages', () => {
    const { state, accountId, ctx } = engineWithAccount();
    const tooSmall = placeOrder(state, request(accountId, 'market', 0.000_000_001), ctx);
    expect(tooSmall.ok ? undefined : tooSmall.error.message).toBe(
      'Quantity must be at least 0.00000001.',
    );
    const offTick = placeOrder(
      state,
      request(accountId, 'limit', 1, { limitPrice: 1.000_000_005 }),
      ctx,
    );
    expect(offTick.ok ? undefined : offTick.error.message).toBe(
      'Price must align to tick size 0.00000001.',
    );
  });

  it('refuses a modification that gives an order a price its type does not take', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const s1 = unwrap(processQuote(s0, quote('Binance:BTCUSDT', 100.0), ctx)).state;
    const { state: s2, value: stop } = unwrap(
      placeOrder(s1, request(accountId, 'stop', 1.0, { stopPrice: 150.0 }), ctx),
    );
    const { state: s3, value: limit } = unwrap(
      placeOrder(s2, request(accountId, 'limit', 1.0), ctx),
    );
    const onStop = modifyOrder(s3, stop, { limitPrice: 160.0 }, ctx);
    const onLimit = modifyOrder(s3, limit, { stopPrice: 95.0 }, ctx);
    expect(onStop.ok ? undefined : onStop.error.kind).toBe('invalid_price');
    expect(onLimit.ok ? undefined : onLimit.error.kind).toBe('invalid_price');
    // The prices an order does take still change, and the result stays a valid protocol order.
    const s4 = unwrap(modifyOrder(s3, stop, { stopPrice: 155.0 }, ctx)).state;
    expect(PaperOrder.parse(findOrder(s4, stop)).stopPrice).toBe(155.0);
  });

  it('supports onQuote with MarketRef and numeric price, reset, stop-limit, slippage, stale and closed quotes', () => {
    const market = { source: 'binance', symbol: 'BTCUSDT' } as const;
    const { state: s0, accountId, ctx, setNow } = engineWithAccount();

    // Update slippage to 2 ticks on a 0.01-tick instrument.
    const settings: PaperAccountSettings = {
      ...PAPER_SETTINGS_DEFAULTS,
      slippageTicks: 2,
    };
    const s1 = unwrap(updateAccount(s0, accountId, { settings })).state;
    const inst: PaperInstrument = { ...instrument('BTCUSDT'), tickSize: 0.01 };

    // Feed a simple numeric quote via onQuote.
    const s2 = unwrap(onQuote(s1, market, 100, ctx)).state;

    // Place a stop-limit buy: stop 105, limit 106, with takeProfit 120 and stopLoss 95.
    const { state: s3, value: slId } = unwrap(
      placeOrder(
        s2,
        request(accountId, 'stop_limit', 1, {
          instrument: inst,
          stopPrice: 105,
          limitPrice: 106,
          takeProfit: 120,
          stopLoss: 95,
        }),
        ctx,
      ),
    );
    expect(findOrder(s3, slId).stopTriggered).toBe(false);

    // Price spikes to 108 -> stop triggers, limit 106 not eligible yet.
    const s4 = unwrap(onQuote(s3, market, 108, ctx)).state;
    expect(findOrder(s4, slId).stopTriggered).toBe(true);
    expect(findOrder(s4, slId).status).toBe('working');

    // Price pulls back to 105.5 -> limit fills at 105.5 + 2 * 0.01 slippage = 105.52, spawning brackets.
    const s5 = unwrap(onQuote(s4, market, 105.5, ctx)).state;
    const filled = findOrder(s5, slId);
    expect(filled.status).toBe('filled');
    expect(filled.averageFillPrice).toBeCloseTo(105.52, 9);
    expect(workingProtection(s5)).toHaveLength(2);

    // Protocol projection parses cleanly against @md/protocol/paper.
    const accountState = must(
      toProtocolAccountState(s5, accountId, computeAccountMetrics(s5, accountId)),
      'protocol account state',
    );
    expect(PaperAccountState.parse(accountState)).toEqual(accountState);

    // Stale quote rejects a new market order.
    setNow(BASE_TIME + 60_000);
    const staleRes = placeOrder(s5, request(accountId, 'market', 1, { instrument: inst }), ctx);
    expect(staleRes.ok).toBe(false);
    if (!staleRes.ok) {
      expect(staleRes.error.kind).toBe('stale_market_data');
    }

    // Closed market leaves working orders untouched.
    const s6 = unwrap(
      onQuote(s5, market, { last: 125, timestamp: BASE_TIME + 60_000, isMarketOpen: false }, ctx),
    ).state;
    expect(s6.positions).toHaveLength(1);

    // Fresh quote allows closePosition (1x) to flatten.
    const s7 = unwrap(onQuote(s6, market, 110, ctx)).state;
    const s8 = unwrap(closePosition(s7, accountId, market, false, ctx)).state;
    expect(s8.positions).toEqual([]);

    // Reset restores balance, clears history, keeps name and bumps revision.
    const s9 = unwrap(reset(s8, ctx)).state;
    expect(s9.orders).toEqual([]);
    expect(s9.fills).toEqual([]);
    expect(s9.positions).toEqual([]);
    expect(s9.closedTrades).toEqual([]);
    expect(s9.accounts[0]?.cashBalance).toBe(100_000);
    expect(s9.accounts[0]?.realizedPnl).toBe(0);
    expect(s9.accounts[0]?.revision).toBe(2);

    // Account selection & deletion.
    const { state: s10, value: secondId } = unwrap(
      createAccount(s9, { name: 'Second', currency: 'usd', initialBalance: 5_000 }, ctx),
    );
    const s11 = unwrap(selectAccount(s10, accountId)).state;
    expect(s11.selectedAccountId).toBe(accountId);
    const s12 = unwrap(deleteAccount(s11, accountId)).state;
    expect(s12.selectedAccountId).toBe(secondId);
  });
});

// MARK: Property tests

/** The candidate state of a step: a refusal that recorded an audit row still moves the state on. */
function settle<T>(result: EngineResult<T>, previous: PaperEngineState): PaperEngineState {
  return result.ok ? result.state : (result.state ?? previous);
}

function sum<T>(items: readonly T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

describe('paper/engine property tests', () => {
  it('balance plus open positions cost equals starting balance plus realised P&L over any order sequence', () => {
    // A 0.01 tick so slippage moves fills by whole cents; two markets so positions are kept apart.
    const markets = [
      { ...instrument('BTCUSDT'), tickSize: 0.01 },
      { ...instrument('ETHUSDT'), tickSize: 0.01 },
    ] as const;
    const stepArb = fc.record({
      market: fc.constantFrom(...markets),
      price: fc.integer({ min: 10, max: 500 }),
      action: fc.constantFrom<'market' | 'limit' | 'stop' | 'cancel'>(
        'market',
        'limit',
        'stop',
        'cancel',
      ),
      side: fc.constantFrom<'buy' | 'sell'>('buy', 'sell'),
      qty: fc.integer({ min: 1, max: 5 }),
      offset: fc.integer({ min: -20, max: 20 }),
      bracket: fc.boolean(),
    });
    const commissionArb = fc.constantFrom<PaperAccountSettings['commission']>(
      { kind: 'none' },
      { kind: 'fixed_per_order', value: 1.5 },
      { kind: 'percentage', value: 0.1 },
      { kind: 'per_contract', value: 0.25 },
    );

    fc.assert(
      fc.property(
        // Small balances too, so gaps and fees refuse orders along the way.
        fc.integer({ min: 1_000, max: 200_000 }),
        commissionArb,
        fc.integer({ min: 0, max: 3 }),
        fc.array(stepArb, { minLength: 1, maxLength: 40 }),
        (initialBalance, commission, slippageTicks, steps) => {
          const settings: PaperAccountSettings = {
            ...PAPER_SETTINGS_DEFAULTS,
            commission,
            slippageTicks,
          };
          const { state: start, accountId, ctx, setNow } = smallEngine(initialBalance, settings);
          let state = start;
          let t = BASE_TIME;

          for (const step of steps) {
            t += 1_000;
            setNow(t);
            const market = step.market;
            state = settle(
              onQuote(
                state,
                market.market,
                { bid: step.price - 0.5, ask: step.price + 0.5, last: step.price },
                ctx,
              ),
              state,
            );
            if (step.action === 'cancel') {
              const live = state.orders.find((order) => isOrderWorking(order.status));
              if (live !== undefined) {
                state = settle(cancelOrder(state, live.id, ctx), state);
              }
            } else {
              const level = Math.max(1, step.price + step.offset);
              const buy = step.side === 'buy';
              state = settle(
                placeOrder(
                  state,
                  request(accountId, step.action, step.qty, {
                    instrument: market,
                    side: step.side,
                    limitPrice: step.action === 'limit' ? level : undefined,
                    stopPrice: step.action === 'stop' ? level : undefined,
                    takeProfit: step.bracket
                      ? buy
                        ? level + 15
                        : Math.max(1, level - 15)
                      : undefined,
                    stopLoss: step.bracket
                      ? buy
                        ? Math.max(1, level - 15)
                        : level + 15
                      : undefined,
                  }),
                  ctx,
                ),
                state,
              );
            }

            const account = must(
              state.accounts.find((candidate) => candidate.id === accountId),
              'account',
            );
            // The cash ledger from the fill log alone: what was paid and received, less fees.
            const ledger =
              account.initialBalance -
              sum(state.fills, (fill) => {
                const signed = fill.side === 'buy' ? fill.quantity : -fill.quantity;
                return signed * fill.price + fill.commission;
              });
            // What the open positions cost at their average entry (a short's is negative).
            const openCost = sum(
              state.positions,
              (position) => position.signedQuantity * position.averageEntryPrice,
            );
            expect(ledger + openCost).toBeCloseTo(account.initialBalance + account.realizedPnl, 6);
            expect(account.cashBalance).toBeCloseTo(
              account.initialBalance + account.realizedPnl,
              6,
            );

            // Realised P&L is the closed trades' gross less every fee charged, and each fee is
            // either booked to a closed trade or still carried by an open position.
            const fees = sum(state.fills, (fill) => fill.commission);
            expect(account.realizedPnl).toBeCloseTo(
              sum(state.closedTrades, (trade) => trade.grossPnl) - fees,
              6,
            );
            expect(
              sum(state.closedTrades, (trade) => trade.commission) +
                sum(state.positions, (position) => position.commissions),
            ).toBeCloseTo(fees, 6);

            for (const market of markets) {
              const key = instrumentKey(market.market);
              const position = state.positions.find(
                (candidate) => instrumentKey(candidate.instrument.market) === key,
              );
              const signed = position?.signedQuantity ?? 0;
              // A position is the net of its fills.
              expect(signed).toBeCloseTo(
                sum(
                  state.fills.filter((fill) => instrumentKey(fill.instrument.market) === key),
                  (fill) => (fill.side === 'buy' ? fill.quantity : -fill.quantity),
                ),
                9,
              );
              // Protection only ever reduces its position, and at worst closes it.
              for (const order of workingProtection(state)) {
                if (instrumentKey(order.instrument.market) !== key) {
                  continue;
                }
                expect(order.side === 'sell' ? signed > 0 : signed < 0).toBe(true);
                expect(order.quantity - order.filledQuantity).toBeLessThanOrEqual(
                  Math.abs(signed) + 1e-9,
                );
              }
            }
            for (const order of state.orders) {
              expect(order.filledQuantity).toBeCloseTo(
                sum(
                  state.fills.filter((fill) => fill.orderId === order.id),
                  (fill) => fill.quantity,
                ),
                9,
              );
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('a filled bracket always cancels its OCO sibling', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'buy' | 'sell'>('buy', 'sell'),
        fc.constantFrom<'market' | 'limit'>('market', 'limit'),
        fc.integer({ min: 50, max: 300 }),
        fc.integer({ min: 5, max: 40 }),
        fc.integer({ min: 5, max: 40 }),
        fc.integer({ min: 1, max: 10 }),
        // A position held before the bracketed entry: the bracket then protects only the entry,
        // so its fill leaves a position open and only the OCO link can cancel the sibling.
        fc.integer({ min: 0, max: 3 }),
        fc.constantFrom<'tp' | 'sl'>('tp', 'sl'),
        (side, orderType, entryPrice, tpDist, slDist, qty, held, triggerWhich) => {
          const { state: start, accountId, ctx, setNow } = engineWithAccount();
          const btc = instrument('BTCUSDT');

          const takeProfit = side === 'buy' ? entryPrice + tpDist : entryPrice - tpDist;
          const stopLoss = side === 'buy' ? entryPrice - slDist : entryPrice + slDist;

          // Seed initial quote so market orders fill immediately and limit orders rest first.
          const initialPrice =
            orderType === 'market'
              ? entryPrice
              : side === 'buy'
                ? entryPrice + 10
                : entryPrice - 10;
          let state = unwrap(onQuote(start, btc.market, initialPrice, ctx)).state;
          if (held > 0) {
            state = unwrap(
              placeOrder(state, request(accountId, 'market', held, { instrument: btc, side }), ctx),
            ).state;
          }

          state = unwrap(
            placeOrder(
              state,
              request(accountId, orderType, qty, {
                instrument: btc,
                side,
                limitPrice: orderType === 'limit' ? entryPrice : undefined,
                takeProfit,
                stopLoss,
              }),
              ctx,
            ),
          ).state;

          if (orderType === 'limit') {
            setNow(BASE_TIME + 1_000);
            state = unwrap(onQuote(state, btc.market, entryPrice, ctx)).state;
          }

          // Both bracket children must now be working, share an ocoGroupId and cover the entry.
          const brackets = workingProtection(state);
          expect(brackets).toHaveLength(2);
          const tpOrder = must(
            brackets.find((o) => o.role === 'take_profit'),
            'take_profit child',
          );
          const slOrder = must(
            brackets.find((o) => o.role === 'stop_loss'),
            'stop_loss child',
          );
          expect(tpOrder.ocoGroupId).toBeDefined();
          expect(tpOrder.ocoGroupId).toBe(slOrder.ocoGroupId);
          expect(tpOrder.quantity).toBe(qty);
          expect(slOrder.quantity).toBe(qty);

          // Move the market to trigger either TP or SL.
          setNow(BASE_TIME + 2_000);
          const triggerPrice =
            triggerWhich === 'tp'
              ? side === 'buy'
                ? takeProfit + 1
                : takeProfit - 1
              : side === 'buy'
                ? stopLoss - 1
                : stopLoss + 1;
          state = unwrap(onQuote(state, btc.market, triggerPrice, ctx)).state;

          const filledChild = findOrder(state, triggerWhich === 'tp' ? tpOrder.id : slOrder.id);
          const siblingChild = findOrder(state, triggerWhich === 'tp' ? slOrder.id : tpOrder.id);

          expect(filledChild.status).toBe('filled');
          expect(siblingChild.status).toBe('canceled');
          expect(siblingChild.reservedMargin).toBe(0);
          const cancels = state.orderEvents.filter(
            (event) => event.orderId === siblingChild.id && event.kind === 'canceled',
          );
          expect(cancels).toHaveLength(1);
          if (held === 0) {
            expect(state.positions).toEqual([]);
          } else {
            expect(state.positions[0]?.signedQuantity).toBe(side === 'buy' ? held : -held);
            expect(cancels[0]?.message).toBe('PAPER OCO counterpart canceled');
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

// MARK: Sizes on the quantity grid (docs/values.md, V1.5)

describe('paper/engine keeps sizes on the quantity grid', () => {
  const KEY = 'Binance:BTCUSDT';

  /** Market orders filled in turn at one price, on a fresh account. */
  function traded(steps: readonly (readonly ['buy' | 'sell', number])[]): PaperEngineState {
    const { state: s0, accountId, ctx } = engineWithAccount();
    let state = unwrap(processQuote(s0, quote(KEY, 100.0), ctx)).state;
    for (const [side, quantity] of steps) {
      state = unwrap(
        placeOrder(state, request(accountId, 'market', quantity, { side }), ctx),
      ).state;
    }
    return state;
  }

  it('a position built or closed in parts closes exactly', () => {
    // Each of these sums to a sliver in doubles: 5.55e-17, -1.1e-16, -2.8e-17, 4.4e-16.
    const sequences: readonly (readonly (readonly ['buy' | 'sell', number])[])[] = [
      [
        ['buy', 0.1],
        ['buy', 0.2],
        ['sell', 0.3],
      ],
      [
        ['buy', 0.7],
        ['buy', 0.2],
        ['buy', 0.1],
        ['sell', 1],
      ],
      [
        ['buy', 0.3],
        ['sell', 0.1],
        ['sell', 0.1],
        ['sell', 0.1],
      ],
      [
        ['buy', 1.1],
        ['buy', 2.2],
        ['sell', 3.3],
      ],
      [
        ['sell', 0.1],
        ['sell', 0.2],
        ['buy', 0.3],
      ],
    ];
    for (const steps of sequences) {
      const state = traded(steps);
      expect(state.positions, JSON.stringify(steps)).toEqual([]);
      expect(state.orders.filter((order) => isOrderWorking(order.status))).toEqual([]);
    }
  });

  it('a position added to in parts holds the decimal sum', () => {
    const state = traded([
      ['buy', 0.1],
      ['buy', 0.2],
    ]);
    expect(state.positions[0]?.signedQuantity).toBe(0.3);
    const closed = traded([
      ['buy', 0.1],
      ['buy', 0.2],
      ['sell', 0.1],
    ]);
    expect(closed.positions[0]?.signedQuantity).toBe(0.2);
    expect(closed.closedTrades[0]?.quantity).toBe(0.1);
  });

  it('two bracketed buys whose take-profits both fill leave nothing behind', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    let state = unwrap(processQuote(s0, quote(KEY, 100.0), ctx)).state;
    for (const quantity of [0.1, 0.2]) {
      state = unwrap(placeOrder(state, bracketedBuy(accountId, quantity), ctx)).state;
    }
    expect(state.positions[0]?.signedQuantity).toBe(0.3);
    state = unwrap(processQuote(state, quote(KEY, 125.0), ctx)).state;
    expect(state.positions).toEqual([]);
    expect(workingProtection(state)).toEqual([]);
  });

  it('property: fills that sum to nothing leave no position and no working order', () => {
    // Quantities are whole steps of 0.00000001, as every accepted order has.
    const quantity = fc.integer({ min: 1, max: 500_000_000 }).map((steps) => steps / 1e8);
    fc.assert(
      fc.property(
        fc.array(quantity, { minLength: 1, maxLength: 6 }),
        fc.boolean(),
        fc.boolean(),
        (quantities, shortFirst, closeInOne) => {
          const open = shortFirst ? 'sell' : 'buy';
          const close = shortFirst ? 'buy' : 'sell';
          const opened = traded(quantities.map((each) => [open, each] as const));
          const held = Math.abs(opened.positions[0]?.signedQuantity ?? 0);
          const closing = closeInOne ? [held] : [...quantities].reverse();
          const state = traded([
            ...quantities.map((each) => [open, each] as const),
            ...closing.map((each) => [close, each] as const),
          ]);
          expect(state.positions).toEqual([]);
          expect(state.orders.filter((order) => isOrderWorking(order.status))).toEqual([]);
          const metrics = computeAccountMetrics(state, must(state.accounts[0], 'account').id);
          expect(metrics.positionMargin).toBe(0);
          expect(metrics.ordersMargin).toBe(0);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('property: a held size is always a whole number of steps', () => {
    const quantity = fc.integer({ min: 1, max: 500_000_000 }).map((steps) => steps / 1e8);
    fc.assert(
      fc.property(fc.array(quantity, { minLength: 1, maxLength: 8 }), (quantities) => {
        const state = traded(quantities.map((each) => ['buy', each] as const));
        const held = must(state.positions[0], 'position').signedQuantity;
        const steps = quantities.reduce((sum, each) => sum + Math.round(each * 1e8), 0);
        expect(held).toBe(steps / 1e8);
      }),
      { numRuns: 300 },
    );
  });

  it('a sliver an older build left is taken off by the next price on its market', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const sliver = {
      accountId,
      instrument: instrument('BTCUSDT'),
      signedQuantity: 5.551115123125783e-17,
      averageEntryPrice: 99.99999999999999,
      realizedGrossPnl: 0,
      commissions: 0,
      openedAt: BASE_TIME,
      updatedAt: BASE_TIME,
    };
    const other = { ...sliver, instrument: instrument('ETHUSDT'), signedQuantity: 0.5 };
    const stuck: PaperEngineState = { ...s0, positions: [sliver, other] };
    // The price of another market leaves it alone; its own takes it off, and only it.
    const elsewhere = unwrap(processQuote(stuck, quote('Binance:ETHUSDT', 50.0), ctx)).state;
    expect(elsewhere.positions).toHaveLength(2);
    const healed = unwrap(processQuote(stuck, quote(KEY, 100.0), ctx)).state;
    expect(healed.positions.map((position) => position.signedQuantity)).toEqual([0.5]);
    // An account the caller skips is not touched.
    const skipped = unwrap(
      processQuote(stuck, quote(KEY, 100.0), ctx, { skipAccountIds: new Set([accountId]) }),
    ).state;
    expect(skipped.positions).toHaveLength(2);
  });

  it('a fill against a sliver opens afresh instead of closing or reversing it', () => {
    const { state: s0, accountId, ctx } = engineWithAccount();
    const withQuote = unwrap(processQuote(s0, quote(KEY, 100.0), ctx)).state;
    const stuck: PaperEngineState = {
      ...withQuote,
      positions: [
        {
          accountId,
          instrument: instrument('BTCUSDT'),
          signedQuantity: 5.551115123125783e-17,
          averageEntryPrice: 90,
          realizedGrossPnl: 0,
          commissions: 0,
          openedAt: BASE_TIME,
          updatedAt: BASE_TIME,
        },
      ],
    };
    const sold = unwrap(
      placeOrder(stuck, request(accountId, 'market', 0.25, { side: 'sell' }), ctx),
    ).state;
    expect(sold.positions.map((position) => position.signedQuantity)).toEqual([-0.25]);
    expect(sold.closedTrades).toEqual([]);
    expect(sold.positions[0]?.averageEntryPrice).toBe(99.5);
  });
});

describe('paper/engine step helpers beyond the DegenView tests', () => {
  it('reads the decimals of an increment under a billionth', () => {
    expect(decimalPlaces(1e-8)).toBe(8);
    expect(decimalPlaces(1e-10)).toBe(10);
    expect(decimalPlaces(1e-12)).toBe(12);
    expect(validateStep(0.000_000_000_25, 1e-10, false)?.kind).toBe('invalid_quantity');
  });

  it('puts a sum back on its grid', () => {
    expect(onGrid(0.1 + 0.2, 0.000_000_01)).toBe(0.3);
    expect(onGrid(0.1 + 0.2 - 0.3, 0.000_000_01)).toBe(0);
    expect(onGrid(-(0.1 + 0.2), 0.000_000_01)).toBe(-0.3);
    expect(onGrid(3, 1)).toBe(3);
    expect(onGrid(0.62, 0)).toBe(0.62);
  });
});
