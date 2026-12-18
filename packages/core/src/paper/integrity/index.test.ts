// Ported from DegenView src/model/paper/integrity.rs (GPL-3.0-only).
import { PAPER_SETTINGS_DEFAULTS, type PaperOrderType } from '@md/protocol/paper';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAccount, placeOrder, processQuote } from '../engine/index.ts';
import {
  createChartInstrument,
  createEmptyState,
  createSequentialIdGenerator,
  type EngineOrderRequest,
  type EngineResult,
  type PaperEngineContext,
  type PaperEngineState,
} from '../types/index.ts';
import { integrityIssues, MAX_INTEGRITY_ISSUES } from './index.ts';

function unwrap<T>(result: EngineResult<T>): { state: PaperEngineState; value: T } {
  if (!result.ok) {
    throw new Error(`Expected ok result, got ${result.error.kind}: ${result.error.message}`);
  }
  return { state: result.state, value: result.value };
}

function nowPerformanceMs(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf !== undefined ? perf.now() : Date.now();
}

/** A snapshot the engine built: one account, a filled order, a position and a working order. */
function sound(): PaperEngineState {
  const now = 1_763_700_000_000;
  const ctx: PaperEngineContext = {
    now,
    nextId: createSequentialIdGenerator(),
  };
  let state = createEmptyState();
  const created = unwrap(
    createAccount(
      state,
      {
        name: 'T',
        currency: 'usd',
        initialBalance: 100_000.0,
        settings: PAPER_SETTINGS_DEFAULTS,
      },
      ctx,
    ),
  );
  state = created.state;
  const accountId = created.value;

  state = unwrap(
    processQuote(
      state,
      {
        instrumentKey: 'Binance:BTCUSDT',
        bid: 99.5,
        ask: 100.5,
        last: 100.0,
        timestamp: now,
        isMarketOpen: true,
      },
      ctx,
    ),
  ).state;

  const makeRequest = (type: PaperOrderType, limitPrice?: number): EngineOrderRequest => ({
    accountId,
    instrument: createChartInstrument('BTCUSDT', 'BTC', 'binance'),
    side: 'buy',
    type,
    quantity: 1.0,
    limitPrice,
    stopPrice: undefined,
    timeInForce: 'good_til_canceled',
    takeProfit: 120.0,
    stopLoss: 50.0,
  });

  state = unwrap(placeOrder(state, makeRequest('market'), ctx)).state;
  state = unwrap(placeOrder(state, makeRequest('limit', 10.0), ctx)).state;
  return state;
}

function assertFlags(snapshot: PaperEngineState, needle: string): void {
  const issues = integrityIssues(snapshot);
  expect(
    issues.some((issue) => issue.includes(needle)),
    `${JSON.stringify(needle)} not in ${JSON.stringify(issues)}`,
  ).toBe(true);
}

describe('paper/integrity (ported from DegenView model/paper/integrity.rs)', () => {
  it('what_the_engine_builds_is_sound', () => {
    const snapshot = sound();
    expect(snapshot.orders.length > 0 && snapshot.positions.length > 0).toBe(true);
    expect(integrityIssues(snapshot)).toEqual([]);
    expect(integrityIssues(createEmptyState())).toEqual([]);
  });

  it('each_broken_relationship_is_named', () => {
    const base = sound();
    const firstAccount = base.accounts[0];
    const firstOrder = base.orders[0];
    const firstPosition = base.positions[0];
    const firstFill = base.fills[0];
    if (
      firstAccount === undefined ||
      firstOrder === undefined ||
      firstPosition === undefined ||
      firstFill === undefined
    ) {
      throw new Error('sound snapshot must contain account, order, position and fill');
    }

    const duplicate: PaperEngineState = {
      ...base,
      accounts: [...base.accounts, { ...firstAccount }],
    };
    assertFlags(duplicate, 'duplicate account id');

    const orphan: PaperEngineState = {
      ...base,
      orders: [{ ...firstOrder, accountId: '999' }, ...base.orders.slice(1)],
    };
    assertFlags(orphan, 'missing account 999');

    const overfilled: PaperEngineState = {
      ...base,
      orders: [{ ...firstOrder, filledQuantity: 5.0 }, ...base.orders.slice(1)],
    };
    assertFlags(overfilled, 'filled beyond');

    const childIndex = base.orders.findIndex((order) => order.parentOrderId !== undefined);
    expect(childIndex).toBeGreaterThanOrEqual(0);
    const parentlessOrders = base.orders.map((order, index) =>
      index === childIndex ? { ...order, parentOrderId: '424242' } : order,
    );
    assertFlags({ ...base, orders: parentlessOrders }, 'missing parent');

    const twice: PaperEngineState = {
      ...base,
      positions: [...base.positions, { ...firstPosition }],
    };
    assertFlags(twice, 'duplicate position');

    const nan: PaperEngineState = {
      ...base,
      accounts: [{ ...firstAccount, cashBalance: Number.NaN }, ...base.accounts.slice(1)],
    };
    assertFlags(nan, 'non-finite balance');

    const tick: PaperEngineState = {
      ...base,
      orders: [
        {
          ...firstOrder,
          instrument: { ...firstOrder.instrument, tickSize: Number.POSITIVE_INFINITY },
        },
        ...base.orders.slice(1),
      ],
    };
    assertFlags(tick, 'invalid instrument');

    const fill: PaperEngineState = {
      ...base,
      fills: [{ ...firstFill, orderId: '777777' }, ...base.fills.slice(1)],
    };
    assertFlags(fill, 'missing order');
  });

  it('a_thousand_orders_are_checked_in_a_blink', () => {
    const base = sound();
    const template = base.orders[0];
    if (template === undefined) {
      throw new Error('sound snapshot must contain an order');
    }
    const extraOrders = Array.from({ length: 5_000 }, (_, index) => ({
      ...template,
      id: String(1_000_000 + index),
    }));
    const snapshot: PaperEngineState = {
      ...base,
      orders: [...base.orders, ...extraOrders],
    };
    const started = nowPerformanceMs();
    expect(integrityIssues(snapshot)).toEqual([]);
    expect(nowPerformanceMs() - started).toBeLessThan(250);
  });

  it('property: issue list is capped at MAX_INTEGRITY_ISSUES even under many faults', () => {
    const base = sound();
    const template = base.orders[0];
    if (template === undefined) {
      throw new Error('sound snapshot must contain an order');
    }
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 50 }), (brokenCount) => {
        const badOrders = Array.from({ length: brokenCount }, (_, index) => ({
          ...template,
          id: String(500_000 + index),
          accountId: '999999',
        }));
        const issues = integrityIssues({
          ...base,
          orders: [...base.orders, ...badOrders],
        });
        expect(issues.length).toBeGreaterThan(0);
        expect(issues.length).toBeLessThanOrEqual(MAX_INTEGRITY_ISSUES);
        if (brokenCount >= MAX_INTEGRITY_ISSUES) {
          expect(issues.length).toBe(MAX_INTEGRITY_ISSUES);
        }
      }),
      { numRuns: 50 },
    );
  });
});
