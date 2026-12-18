// Ported from DegenView src/model/paper/export.rs (GPL-3.0-only).
import type { EntityId, EpochMs } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import {
  createChartInstrument,
  createEmptyState,
  type PaperClosedTrade,
  type PaperEngineState,
} from '../types/index.ts';
import {
  exportAccount,
  exportFiles,
  exportRowCount,
  exportSummary,
  FILLS_FILE,
  isExportEmpty,
  ORDERS_FILE,
  ORDERS_HEADER,
  type PaperExport,
  quoteCsvField,
  TRADES_FILE,
  TRADES_HEADER,
} from './index.ts';

function trade(
  id: EntityId,
  accountId: EntityId,
  symbol: string,
  exitAt: EpochMs,
): PaperClosedTrade {
  return {
    id,
    accountId,
    instrument: createChartInstrument(symbol, symbol, 'binance'),
    side: 'long',
    entryAt: 0,
    exitAt,
    entryPrice: 100.0,
    exitPrice: 110.5,
    quantity: 2.0,
    grossPnl: 21.0,
    commission: 1.0,
  };
}

describe('paper/format export (ported from DegenView model/paper/export.rs)', () => {
  it('an_account_with_no_activity_has_nothing_to_export', () => {
    const snapshot = createEmptyState();
    const exported = exportAccount(snapshot, '1');
    expect(isExportEmpty(exported)).toBe(true);
    expect(exportRowCount(exported)).toBe(0);
    expect(exported.orders).toBe(`${ORDERS_HEADER}\n`);
    expect(exportFiles(exported).map(([name]) => name)).toEqual([
      ORDERS_FILE,
      FILLS_FILE,
      TRADES_FILE,
    ]);
  });

  it('only_the_chosen_accounts_rows_are_written_oldest_first', () => {
    const snapshot: PaperEngineState = {
      ...createEmptyState(),
      closedTrades: [
        trade('2', '1', 'ETHUSDT', 2_000),
        trade('1', '1', 'BTCUSDT', 1_000),
        trade('3', '9', 'SOLUSDT', 500),
      ],
    };
    const exported = exportAccount(snapshot, '1');
    expect(exported.tradeRows).toBe(2);
    const lines = exported.trades.trimEnd().split('\n');
    expect(lines[0]).toBe(TRADES_HEADER);
    expect(lines[1]).toBe(
      '1,"BTCUSDT",long,2,100,110.5,21,1,20,1970-01-01T00:00:00.000Z,1970-01-01T00:00:01.000Z',
    );
    expect(lines[2]?.startsWith('2,"ETHUSDT"')).toBe(true);
    expect(exported.trades.includes('SOLUSDT'), "another account's trade").toBe(false);
    expect(isExportEmpty(exported)).toBe(false);
  });

  it('symbols_are_quoted_and_quotes_doubled', () => {
    expect(quoteCsvField('BTC"X')).toBe('"BTC""X"');
  });

  it('the_summary_counts_and_pluralises', () => {
    const exported: PaperExport = {
      orders: '',
      fills: '',
      trades: '',
      orderRows: 3,
      fillRows: 1,
      tradeRows: 0,
    };
    expect(exportSummary(exported)).toBe('3 orders, 1 fill and 0 closed trades');
  });
});
