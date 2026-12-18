// Ported from DegenView src/model/paper/mod.rs (GPL-3.0-only).
import type { SourceId } from '@md/protocol/base';
import { ERROR_CODES } from '@md/protocol/errors';
import {
  PAPER_SETTINGS_DEFAULTS,
  PaperAccountState,
  PaperCommission,
  PaperInstrument,
  PaperOrder,
  PaperPosition,
} from '@md/protocol/paper';
import { describe, expect, it } from 'vitest';
import { computeAccountMetrics } from '../engine/index.ts';
import {
  closedTradeNetPnl,
  createChartInstrument,
  createDefaultAccount,
  createEmptyState,
  decodeSnapshot,
  type EnginePosition,
  executablePrice,
  fromProtocolPosition,
  fromProtocolQuote,
  instrumentKey,
  isOrderWorking,
  leverageForAssetClass,
  type PaperQuote,
  type PaperTradingError,
  paperErrors,
  paperErrorToProtocolCode,
  plainNumber,
  positionQuantity,
  positionSide,
  remainingQuantity,
  toProtocolAccountList,
  toProtocolAccountState,
  toProtocolPosition,
} from './index.ts';

function instrument(source: SourceId): PaperInstrument {
  return createChartInstrument('BTCUSDT', 'Bitcoin', source);
}

describe('paper/types (ported from DegenView model/paper/mod.rs)', () => {
  it('instrument_asset_class_and_defaults', () => {
    const stock = instrument('alpaca');
    expect(stock.assetClass).toBe('stock');
    expect(stock.tickSize).toBe(0.000_000_01);
    expect(stock.minimumQuantity).toBe(1.0);

    const crypto = instrument('binance');
    expect(crypto.assetClass).toBe('crypto');

    const prediction = instrument('polymarket');
    expect(prediction.assetClass).toBe('prediction');
    expect(prediction.tickSize).toBe(0.001);
  });

  it('order_status_working', () => {
    expect(isOrderWorking('working')).toBe(true);
    expect(isOrderWorking('partially_filled')).toBe(true);
    expect(isOrderWorking('filled')).toBe(false);
  });

  it('order_remaining_quantity', () => {
    const order: PaperOrder = {
      id: '1',
      accountId: '1',
      instrument: instrument('binance'),
      side: 'buy',
      type: 'market',
      quantity: 10.0,
      filledQuantity: 4.0,
      timeInForce: 'good_til_canceled',
      status: 'partially_filled',
      role: 'entry',
      stopTriggered: false,
      reservedMargin: 0.0,
      createdAt: 0,
      updatedAt: 0,
    };
    expect(remainingQuantity(order)).toBe(6.0);
  });

  it('position_side_and_quantity', () => {
    const long: EnginePosition = {
      accountId: '1',
      instrument: instrument('binance'),
      signedQuantity: 2.0,
      averageEntryPrice: 100.0,
      realizedGrossPnl: 0.0,
      commissions: 0.0,
      openedAt: 0,
      updatedAt: 0,
    };
    expect(positionSide(long)).toBe('long');
    expect(positionQuantity(long)).toBe(2.0);

    const short: EnginePosition = { ...long, signedQuantity: -2.0 };
    expect(positionSide(short)).toBe('short');
    expect(positionQuantity(short)).toBe(2.0);
  });

  it('quote_executable_price_prefers_bid_ask', () => {
    const quote: PaperQuote = {
      instrumentKey: 'binance:btc',
      bid: 99.0,
      ask: 101.0,
      last: 100.0,
      timestamp: 0,
      isMarketOpen: true,
    };
    expect(executablePrice(quote, 'buy')).toEqual({ price: 101.0, source: 'bid_ask' });
    expect(executablePrice(quote, 'sell')).toEqual({ price: 99.0, source: 'bid_ask' });

    const lastOnly: PaperQuote = {
      ...quote,
      bid: undefined,
      ask: undefined,
    };
    expect(executablePrice(lastOnly, 'buy')).toEqual({
      price: 100.0,
      source: 'last_price_fallback',
    });

    const emptyQuote: PaperQuote = {
      ...quote,
      bid: undefined,
      ask: undefined,
      last: undefined,
    };
    expect(executablePrice(emptyQuote, 'buy')).toBeUndefined();
  });

  it('stocks_trade_without_leverage_by_default', () => {
    const leverage = PAPER_SETTINGS_DEFAULTS.leverage;
    expect(leverageForAssetClass(leverage, 'stock')).toBe(1.0);
  });

  it('snapshot_decodes_old_rows', () => {
    const snapshot = decodeSnapshot(JSON.parse('{}'));
    expect(snapshot.accounts).toEqual([]);
    expect(snapshot.selectedAccountId).toBeUndefined();

    const commission = PaperCommission.parse(JSON.parse('{"kind":"percentage","value":0.5}'));
    expect(commission).toEqual({ kind: 'percentage', value: 0.5 });
  });

  it('account_new_defaults', () => {
    const account = createDefaultAccount('7', 'Test', 1_000);
    expect(account.id).toBe('7');
    expect(account.initialBalance).toBe(100_000.0);
    expect(account.cashBalance).toBe(100_000.0);
    expect(account.settings.showPositionsOnChart).toBe(true);
  });
});

describe('paper/types protocol conversions and error mapping', () => {
  it('converts instruments, positions, quotes and account state to valid protocol shapes', () => {
    const btc = createChartInstrument('BTCUSDT', 'Bitcoin', 'binance');
    expect(PaperInstrument.parse(btc)).toEqual(btc);
    expect(instrumentKey(btc.market)).toBe('Binance:BTCUSDT');

    const account = createDefaultAccount('acc_1', 'Main', 10_000);
    const enginePos: EnginePosition = {
      accountId: 'acc_1',
      instrument: btc,
      signedQuantity: 2,
      averageEntryPrice: 100,
      realizedGrossPnl: 0,
      commissions: 1.5,
      openedAt: 10_000,
      updatedAt: 10_000,
    };
    const quote = fromProtocolQuote(
      {
        market: btc.market,
        freshness: 'live',
        last: 110,
        time: 12_000,
      },
      12_000,
    );
    expect(quote).toEqual({
      instrumentKey: 'Binance:BTCUSDT',
      last: 110,
      timestamp: 12_000,
      isMarketOpen: true,
    });

    if (quote === undefined) {
      throw new Error('a priced quote converts');
    }
    const quotes = { [quote.instrumentKey]: quote };
    const protoPos = toProtocolPosition(enginePos, quotes);
    expect(PaperPosition.parse(protoPos)).toEqual({
      ...enginePos,
      markPrice: 110,
      unrealizedPnl: 20,
    });
    expect(fromProtocolPosition(protoPos)).toEqual(enginePos);

    const unmarkedPos = toProtocolPosition(enginePos, {});
    expect(PaperPosition.parse(unmarkedPos)).toEqual(enginePos);

    const order: PaperOrder = {
      id: 'ord_1',
      accountId: 'acc_1',
      instrument: btc,
      side: 'buy',
      type: 'limit',
      quantity: 1,
      filledQuantity: 0,
      limitPrice: 90,
      timeInForce: 'good_til_canceled',
      status: 'working',
      role: 'entry',
      stopTriggered: false,
      reservedMargin: 90,
      createdAt: 11_000,
      updatedAt: 11_000,
    };
    expect(PaperOrder.parse(order)).toEqual(order);

    const state = {
      ...createEmptyState(),
      accounts: [account],
      selectedAccountId: 'acc_1',
      positions: [enginePos],
      orders: [order],
      quotes,
    };
    const metrics = computeAccountMetrics(state, 'acc_1');
    const accountState = toProtocolAccountState(state, 'acc_1', metrics);
    expect(accountState).toBeDefined();
    if (accountState !== undefined) {
      expect(PaperAccountState.parse(accountState)).toEqual(accountState);
    }
    expect(toProtocolAccountList(state)).toEqual({ accounts: [account], selectedId: 'acc_1' });
    expect(closedTradeNetPnl({ grossPnl: 50, commission: 2.5 })).toBe(47.5);
  });

  it('decodes only the snapshot shape this engine writes', () => {
    const decoded = decodeSnapshot({ selectedAccountId: '4', journal: [] });
    expect(decoded.selectedAccountId).toBe('4');
    expect(decoded.orders).toEqual([]);
    // A DegenView snapshot's keys are not half-translated into records that are still snake_case.
    const degenview = decodeSnapshot({ selected_account_id: '4', order_events: [{ order_id: 1 }] });
    expect(degenview.selectedAccountId).toBeUndefined();
    expect(degenview.orderEvents).toEqual([]);
  });

  it('gives no engine quote for a protocol quote without a price', () => {
    const market = { source: 'binance', symbol: 'BTCUSDT' } as const;
    expect(fromProtocolQuote({ market, freshness: 'unavailable' }, 12_000)).toBeUndefined();
    expect(
      fromProtocolQuote({ market, freshness: 'unsupported', note: 'no quotes' }, 12_000),
    ).toBeUndefined();
    expect(fromProtocolQuote({ market, freshness: 'market_closed', last: 5 }, 12_000)).toEqual({
      instrumentKey: 'Binance:BTCUSDT',
      last: 5,
      timestamp: 12_000,
      isMarketOpen: false,
    });
  });

  it('writes numbers in messages as Rust writes an f64', () => {
    expect(plainNumber(0.000_000_01)).toBe('0.00000001');
    expect(plainNumber(-2.5e-7)).toBe('-0.00000025');
    expect(plainNumber(1e21)).toBe('1000000000000000000000');
    expect(plainNumber(100_000)).toBe('100000');
    expect(plainNumber(0.1 + 0.2)).toBe('0.30000000000000004');
  });

  it('breaks an exact half cent to the even cent, as Rust {:.2} does', () => {
    // Rust 1.100 prints 300.125 as 300.12 and 0.625 as 0.62; toFixed gives 300.13 and 0.63.
    expect(paperErrors.insufficientFunds(300.125, 0.625).message).toBe(
      'Order rejected: insufficient available funds. Required margin: 300.12; available funds: 0.62.',
    );
    expect(paperErrors.insufficientFunds(0.375, 994.95).message).toContain('0.38;');
    expect(paperErrors.insufficientFunds(1.005, 0).message).toContain('1.00;');
  });

  it('maps every domain error variant to a valid protocol ErrorCode', () => {
    const errors: readonly PaperTradingError[] = [
      paperErrors.accountNotFound(),
      paperErrors.orderNotFound(),
      paperErrors.invalidTransition(),
      paperErrors.invalidQuantity('bad qty'),
      paperErrors.invalidPrice('bad price'),
      paperErrors.staleMarketData(),
      paperErrors.noMarketData(),
      paperErrors.unsupportedCurrencyConversion('eur', 'usd'),
      paperErrors.insufficientFunds(500, 100),
      paperErrors.unsupportedSymbol(),
    ];
    for (const err of errors) {
      const code = paperErrorToProtocolCode(err);
      expect(ERROR_CODES).toContain(code);
      expect(err.message.length).toBeGreaterThan(0);
    }
  });
});
