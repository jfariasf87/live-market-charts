// Ported from DegenView src/model/portfolio/accounting.rs (GPL-3.0-only).

import type { EntityId } from '@md/protocol/base';
import {
  type PortfolioAsset,
  PortfolioClosedPosition,
  PortfolioHolding,
  type PortfolioTransaction,
  type PortfolioTransactionType,
} from '@md/protocol/portfolio';
import { describe, expect, it } from 'vitest';
import { marketKey } from '../../market/instrument/index.ts';
import type { PortfolioQuote } from '../types/index.ts';
import {
  holdings,
  holdingsAndClosed,
  netContributions,
  type PositionBook,
  QUOTE_STALE_MS,
  replayPositions,
  uniqueAssets,
  type ValuedHoldings,
  validateTransaction,
  valuePositions,
} from './index.ts';

function asset(key: string): PortfolioAsset {
  return {
    market: { source: 'binance', symbol: key },
    symbol: key,
    name: '',
    quoteCurrency: 'usd',
  };
}

/** The key positions and quotes are stored under, for the test asset `key`. */
function keyOf(key: string): string {
  return marketKey(asset(key).market);
}

function tx(
  id: number,
  portfolio: number,
  key: string,
  type: PortfolioTransactionType,
  quantity: number,
  price: number,
  ts: number,
  overrides: Partial<PortfolioTransaction> = {},
): PortfolioTransaction {
  return {
    id: String(id),
    revision: 0,
    portfolioId: String(portfolio),
    asset: asset(key),
    type,
    quantity,
    price,
    priceCurrency: 'usd',
    fee: 0,
    feeCurrency: 'usd',
    time: ts,
    notes: '',
    source: 'manual',
    externalId: undefined,
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function ids(single: number): Set<EntityId> {
  return new Set([String(single)]);
}

function closedOf(transactions: readonly PortfolioTransaction[]): ValuedHoldings {
  const result = holdingsAndClosed(transactions, ids(1), undefined, new Map(), 0);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('expected ok');
  return result.value;
}

describe('portfolio accounting (DegenView accounting.rs)', () => {
  it('a_full_close_keeps_its_realized_pnl', () => {
    const transactions = [
      tx(1, 1, 'btc', 'buy', 1.0, 100.0, 100),
      tx(2, 1, 'btc', 'sell', 1.0, 150.0, 200),
    ];
    const { holdings: open, closed } = closedOf(transactions);
    expect(open).toEqual([]);
    expect(closed).toHaveLength(1);
    expect(closed[0]?.asset.market.symbol).toBe('btc');
    expect(closed[0]?.realizedPnl).toBe(50.0);
    // `holdings` alone still lists open positions only.
    const onlyOpen = holdings(transactions, ids(1), undefined, new Map(), 0);
    expect(onlyOpen.ok).toBe(true);
    if (onlyOpen.ok) {
      expect(onlyOpen.value).toEqual([]);
    }
  });

  it('a_full_close_nets_the_fee_into_realized_pnl', () => {
    const sell = tx(2, 1, 'btc', 'sell', 1.0, 150.0, 200, { fee: 2.0 });
    const { closed } = closedOf([tx(1, 1, 'btc', 'buy', 1.0, 100.0, 100), sell]);
    expect(closed[0]?.realizedPnl).toBe(48.0);
  });

  it('closing_and_reopening_does_not_count_the_old_profit_twice', () => {
    const { holdings: open, closed } = closedOf([
      tx(1, 1, 'btc', 'buy', 1.0, 100.0, 100),
      tx(2, 1, 'btc', 'sell', 1.0, 150.0, 200),
      tx(3, 1, 'btc', 'buy', 1.0, 200.0, 300),
    ]);
    // The reopened position is one position: its realized profit lives on the holding.
    expect(closed).toEqual([]);
    expect(open).toHaveLength(1);
    expect(open[0]?.realizedPnl).toBe(50.0);
    expect(open[0]?.costBasis).toBe(200.0);
  });

  it('a_partial_close_stays_open_and_a_second_asset_closes_alone', () => {
    const { holdings: open, closed } = closedOf([
      tx(1, 1, 'btc', 'buy', 2.0, 100.0, 100),
      tx(2, 1, 'btc', 'sell', 1.0, 150.0, 200),
      tx(3, 1, 'eth', 'buy', 4.0, 10.0, 100),
      tx(4, 1, 'eth', 'sell', 4.0, 5.0, 200),
    ]);
    expect(open).toHaveLength(1);
    expect(open[0]?.realizedPnl).toBe(50.0);
    expect(closed).toHaveLength(1);
    expect(closed[0]?.realizedPnl).toBe(-20.0);
  });

  it('decimal_quantities_close_exactly', () => {
    // 0.3 - 0.1 is 0.19999999999999998 in binary floating point.
    const { holdings: open, closed } = closedOf([
      tx(1, 1, 'btc', 'buy', 0.3, 100.0, 100),
      tx(2, 1, 'btc', 'sell', 0.1, 100.0, 200),
      tx(3, 1, 'btc', 'sell', 0.2, 100.0, 300),
    ]);
    expect(open).toEqual([]);
    expect(closed).toHaveLength(1);
    expect(Math.abs(closed[0]?.realizedPnl ?? Number.POSITIVE_INFINITY)).toBeLessThan(1e-9);
  });

  it('summed_quantities_leave_no_dust_when_sold', () => {
    // 0.1 + 0.2 is 0.30000000000000004: selling 0.3 must still close the position.
    const { holdings: open, closed } = closedOf([
      tx(1, 1, 'btc', 'buy', 0.1, 100.0, 100),
      tx(2, 1, 'btc', 'buy', 0.2, 100.0, 200),
      tx(3, 1, 'btc', 'sell', 0.3, 100.0, 300),
    ]);
    expect(open).toEqual([]);
    expect(closed).toHaveLength(1);
  });

  it('selling_more_than_held_is_still_refused', () => {
    const result = holdings(
      [tx(1, 1, 'btc', 'buy', 0.3, 100.0, 100), tx(2, 1, 'btc', 'sell', 0.31, 100.0, 200)],
      ids(1),
      undefined,
      new Map(),
      0,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('insufficient_holdings');
    }
  });

  it('a_tiny_real_remainder_is_not_swallowed', () => {
    const { holdings: open } = closedOf([
      tx(1, 1, 'btc', 'buy', 1.0, 100.0, 100),
      tx(2, 1, 'btc', 'sell', 0.99999999, 100.0, 200),
    ]);
    expect(open).toHaveLength(1);
    expect(open[0]?.quantity).toBeGreaterThan(0);
  });

  it('buy_sell_realizes_pnl_and_clears_position', () => {
    const transactions = [
      tx(1, 1, 'btc', 'buy', 2.0, 100.0, 100),
      tx(2, 1, 'btc', 'sell', 1.0, 150.0, 200),
    ];
    const result = holdings(transactions, ids(1), undefined, new Map(), 0);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(1);
      expect(result.value[0]?.quantity).toBe(1.0);
      expect(result.value[0]?.costBasis).toBe(100.0);
      expect(result.value[0]?.realizedPnl).toBe(50.0);
    }
  });

  it('sell_more_than_held_is_rejected', () => {
    const transactions = [
      tx(1, 1, 'btc', 'buy', 1.0, 100.0, 100),
      tx(2, 1, 'btc', 'sell', 2.0, 100.0, 200),
    ];
    const result = holdings(transactions, ids(1), undefined, new Map(), 0);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('insufficient_holdings');
    }
  });

  it('quotes_price_holdings_and_compute_allocation', () => {
    const transactions = [
      tx(1, 1, 'btc', 'buy', 1.0, 100.0, 100),
      tx(2, 1, 'eth', 'buy', 1.0, 100.0, 100),
    ];
    const quotes = new Map<string, PortfolioQuote>([
      [keyOf('btc'), { price: 200.0, previousDayPrice: undefined, timestamp: 0 }],
      [keyOf('eth'), { price: 100.0, previousDayPrice: undefined, timestamp: 0 }],
    ]);
    const result = holdings(transactions, ids(1), undefined, quotes, 0);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(2);
      const btc = result.value.find((h) => h.asset.market.symbol === 'btc');
      expect(btc?.value).toBe(200.0);
      expect(btc?.unrealizedPnl).toBe(100.0);
      expect(btc?.allocation).toBe(200.0 / 300.0);
      expect(btc?.priceStale).toBe(false); // now 0, timestamp 0 → 0s old → fresh
    }
  });

  it('validate_enforces_quantity_price_and_duplicates', () => {
    const base = tx(1, 1, 'btc', 'buy', 1.0, 100.0, 100);
    expect(validateTransaction(base, undefined, []).ok).toBe(true);

    const zeroQty = { ...base, quantity: 0.0 };
    const zeroQtyRes = validateTransaction(zeroQty, undefined, []);
    expect(zeroQtyRes).toEqual({ ok: false, error: { kind: 'invalid_quantity' } });

    const missingPrice: PortfolioTransaction = { ...base, type: 'buy', price: undefined };
    const missingPriceRes = validateTransaction(missingPrice, undefined, []);
    expect(missingPriceRes).toEqual({ ok: false, error: { kind: 'missing_price' } });
  });

  it('net_contributions_tracks_cash_flow', () => {
    const transactions = [
      tx(1, 1, 'btc', 'buy', 1.0, 100.0, 100),
      tx(2, 1, 'btc', 'sell', 1.0, 150.0, 200),
    ];
    expect(netContributions(transactions, ids(1), undefined)).toBe(100.0 - 150.0);
  });

  it('holdings_come_out_in_a_fixed_order', () => {
    const ledger = ['d', 'b', 'e', 'a', 'c'].map((key, index) =>
      tx(index + 1, 1, key, 'buy', 1.0, 10.0, index),
    );
    const portfolioIds = ids(1);
    for (let i = 0; i < 8; i += 1) {
      const result = holdings(ledger, portfolioIds, undefined, new Map(), 0);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.map((h) => h.asset.market.symbol)).toEqual(['a', 'b', 'c', 'd', 'e']);
      }
    }
  });
});

describe('portfolio accounting additional coverage', () => {
  it('handles transfer_out, fee, adjustment, rewards, duplicates and quote staleness', () => {
    const txs = [
      tx(1, 1, 'btc', 'buy', 2.0, 100.0, 100, { fee: 10.0 }), // qty 2, basis 210, avg 105
      tx(2, 1, 'btc', 'transfer_out', 0.5, 0, 200, { price: undefined, fee: 5.0 }), // qty 1.5, basis 157.5 + 5 = 162.5
      tx(3, 1, 'btc', 'fee', 0.5, 0, 300, { price: undefined, fee: 2.0 }), // disposed 162.5/3 = 54.166..., realized -(disposed+2)
      tx(4, 1, 'btc', 'staking_reward', 1.0, 0, 400, { price: undefined }), // qty 2.0, basis unchanged
    ];
    const positions = replayPositions(txs, ids(1));
    expect(positions.ok).toBe(true);
    if (positions.ok) {
      const valued = valuePositions(
        positions.value,
        { [keyOf('btc')]: { price: 120, timestamp: 1_000 } },
        1_000 + QUOTE_STALE_MS + 1,
      );
      // The fee transaction disposes of half a unit at the average cost left after the transfer.
      const disposed = (162.5 / 1.5) * 0.5;
      expect(valued.holdings).toHaveLength(1);
      expect(valued.holdings[0]?.quantity).toBe(2.0);
      expect(valued.holdings[0]?.costBasis).toBe(162.5 - disposed);
      expect(valued.holdings[0]?.realizedPnl).toBe(-(disposed + 2.0));
      expect(valued.holdings[0]?.priceStale).toBe(true);
    }

    const imported = tx(10, 1, 'btc', 'buy', 1.0, 100.0, 500, {
      source: 'csv',
      externalId: 'row-1',
    });
    expect(validateTransaction(imported, undefined, [imported])).toEqual({
      ok: false,
      error: { kind: 'duplicate_external_transaction' },
    });
    expect(validateTransaction(imported, imported.id, [imported]).ok).toBe(true);

    const mismatchedFee = tx(11, 1, 'btc', 'buy', 1.0, 100.0, 500, {
      fee: 1,
      priceCurrency: 'usd',
      feeCurrency: 'eur',
    });
    expect(validateTransaction(mismatchedFee, undefined, [])).toEqual({
      ok: false,
      error: { kind: 'unsupported_currency', from: 'eur', to: 'usd' },
    });

    expect(uniqueAssets(txs).map((a) => a.market.symbol)).toEqual(['btc']);
  });

  it('net contributions add left to right, as DegenView does', () => {
    // 0.1 + 0.2 + 0.3 is 0.6000000000000001; 0.1 + (0.2 + 0.3) would be 0.6.
    const buys = [
      tx(1, 1, 'btc', 'buy', 1.0, 0.1, 100),
      tx(2, 1, 'btc', 'buy', 1.0, 0.2, 200, { fee: 0.3 }),
    ];
    expect(netContributions(buys, ids(1))).toBe(0.6000000000000001);
    // 0.1 − 0.2 + 1.1 is 1; 0.1 − (0.2 − 1.1) would be 1.0000000000000002.
    const sale = [
      tx(1, 1, 'btc', 'buy', 1.0, 0.1, 100),
      tx(2, 1, 'btc', 'sell', 1.0, 0.2, 200, { fee: 1.1 }),
    ];
    expect(netContributions(sale, ids(1))).toBe(1);
  });

  it('values into the protocol holdings and closed positions the server answers with', () => {
    const named = (symbol: string): PortfolioAsset => ({
      market: { source: 'binance', symbol },
      symbol,
      name: symbol,
      quoteCurrency: 'usd',
    });
    const valued = closedOf([
      tx(1, 1, 'btc', 'buy', 1.0, 100.0, 100, { asset: named('BTCUSDT') }),
      tx(2, 1, 'eth', 'buy', 2.0, 10.0, 100, { asset: named('ETHUSDT') }),
      tx(3, 1, 'sol', 'buy', 1.0, 5.0, 100, { asset: named('SOLUSDT') }),
      tx(4, 1, 'sol', 'sell', 1.0, 6.0, 200, { asset: named('SOLUSDT') }),
    ]);
    const priced = valuePositions(
      unwrapPositions(
        replayPositions(
          [tx(1, 1, 'btc', 'buy', 1.0, 100.0, 100, { asset: named('BTCUSDT') })],
          ids(1),
        ),
      ),
      new Map([[marketKey(named('BTCUSDT').market), { price: 150, timestamp: 0 }]]),
      0,
    );
    for (const holding of [...valued.holdings, ...priced.holdings]) {
      expect(PortfolioHolding.parse(holding)).toEqual(holding);
    }
    expect(valued.closed.map((closed) => PortfolioClosedPosition.parse(closed))).toEqual([
      { asset: named('SOLUSDT'), realizedPnl: 1.0 },
    ]);
  });

  it('treats Binance BTC, btcusdt and BTC/USDT as one market in holdings, quotes and uniqueAssets', () => {
    const binance = (symbol: string): PortfolioAsset => ({
      market: { source: 'binance', symbol },
      symbol,
      name: 'Bitcoin',
      quoteCurrency: 'usd',
    });
    const bybitBtc: PortfolioAsset = {
      market: { source: 'bybit', symbol: 'BTCUSDT' },
      symbol: 'BTCUSDT',
      name: 'Bitcoin',
      quoteCurrency: 'usd',
    };
    const transactions = [
      tx(1, 1, 'BTC', 'buy', 1.0, 100.0, 100, { asset: binance('BTC') }),
      tx(2, 1, 'btcusdt', 'buy', 1.0, 200.0, 200, { asset: binance('btcusdt') }),
      tx(3, 1, 'BTC/USDT', 'sell', 0.5, 250.0, 300, { asset: binance('BTC/USDT') }),
      tx(4, 1, 'BTCUSDT', 'buy', 2.0, 150.0, 400, { asset: bybitBtc }),
    ];

    expect(uniqueAssets(transactions)).toHaveLength(2);

    const quotes = new Map<string, PortfolioQuote>([
      [marketKey({ source: 'binance', symbol: 'BTCUSDT' }), { price: 300.0, timestamp: 500 }],
      [marketKey({ source: 'bybit', symbol: 'BTC' }), { price: 310.0, timestamp: 500 }],
    ]);
    const res = holdingsAndClosed(transactions, ids(1), undefined, quotes, 500);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.closed).toEqual([]);
    expect(res.value.holdings).toHaveLength(2);
    const binanceHolding = res.value.holdings.find((h) => h.asset.market.source === 'binance');
    const bybitHolding = res.value.holdings.find((h) => h.asset.market.source === 'bybit');
    // 1 @ 100 + 1 @ 200 = 2 @ 150 avg; selling 0.5 @ 250 leaves 1.5 @ 225 basis, +50 realized.
    expect(binanceHolding?.quantity).toBe(1.5);
    expect(binanceHolding?.costBasis).toBe(225.0);
    expect(binanceHolding?.realizedPnl).toBe(50.0);
    expect(binanceHolding?.price).toBe(300.0);
    expect(binanceHolding?.value).toBe(450.0);
    expect(binanceHolding?.priceStale).toBe(false);
    expect(bybitHolding?.quantity).toBe(2.0);
    expect(bybitHolding?.price).toBe(310.0);
  });
});

function unwrapPositions(result: ReturnType<typeof replayPositions>): PositionBook {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.kind}`);
  return result.value;
}
