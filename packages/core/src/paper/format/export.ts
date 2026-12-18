// Ported from DegenView src/model/paper/export.rs (GPL-3.0-only).
// The Paper Trading panel's "Export Trading Data": one account's orders, fills and closed
// trades as three CSV files, in the columns the Swift app wrote. Pure text; callers write
// or download the files.

import type { EntityId, EpochMs } from '@md/protocol/base';
import { civilFromDays, divEuclid, plural, remEuclid } from '../../format/index.ts';
import { closedTradeNetPnl, type PaperEngineState, plainNumber } from '../types/index.ts';

export const ORDERS_FILE = 'paper-orders.csv';
export const FILLS_FILE = 'paper-fills.csv';
export const TRADES_FILE = 'paper-trades.csv';

export const ORDERS_HEADER = 'order_id,symbol,side,type,quantity,filled,status,created_at';
export const FILLS_HEADER =
  'fill_id,order_id,symbol,side,quantity,price,commission,price_source,timestamp';
export const TRADES_HEADER =
  'trade_id,symbol,side,quantity,entry_price,exit_price,gross_pnl,commission,net_pnl,entry_time,exit_time';

/** The three files' text and how many data rows each holds (`PaperExport`). */
export type PaperExport = {
  readonly orders: string;
  readonly fills: string;
  readonly trades: string;
  readonly orderRows: number;
  readonly fillRows: number;
  readonly tradeRows: number;
};

/** The files to write, by name (`PaperExport::files`). */
export function exportFiles(
  exported: PaperExport,
): readonly [
  readonly [typeof ORDERS_FILE, string],
  readonly [typeof FILLS_FILE, string],
  readonly [typeof TRADES_FILE, string],
] {
  return [
    [ORDERS_FILE, exported.orders],
    [FILLS_FILE, exported.fills],
    [TRADES_FILE, exported.trades],
  ];
}

/** Total data rows across all three CSV files (`PaperExport::row_count`). */
export function exportRowCount(exported: PaperExport): number {
  return exported.orderRows + exported.fillRows + exported.tradeRows;
}

/** An account that has never traded has nothing worth three files of headers (`PaperExport::is_empty`). */
export function isExportEmpty(exported: PaperExport): boolean {
  return exportRowCount(exported) === 0;
}

/** `"3 orders, 2 fills and 1 closed trade"` (`PaperExport::summary`). */
export function exportSummary(exported: PaperExport): string {
  return `${plural(exported.orderRows, 'order', 'orders')}, ${plural(exported.fillRows, 'fill', 'fills')} and ${plural(exported.tradeRows, 'closed trade', 'closed trades')}`;
}

/** A CSV text field: always quoted, quotes doubled (`quoted`). */
export function quoteCsvField(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function padWhole(value: number, width: number): string {
  const digits = String(Math.abs(value));
  return value < 0 ? `-${digits.padStart(width - 1, '0')}` : digits.padStart(width, '0');
}

/**
 * Epoch milliseconds as `"2024-03-05T14:30:00.250Z"`, keeping millisecond precision
 * (unlike `@md/core/format`'s `iso8601`, which zeroes milliseconds for Coinbase candle queries).
 */
function formatIso8601Ms(epochMs: EpochMs): string {
  const seconds = divEuclid(epochMs, 1_000);
  const millis = remEuclid(epochMs, 1_000);
  const [year, month, day] = civilFromDays(divEuclid(seconds, 86_400));
  const rest = remEuclid(seconds, 86_400);
  const hours = padWhole(Math.floor(rest / 3_600), 2);
  const minutes = padWhole(Math.floor((rest % 3_600) / 60), 2);
  const secs = padWhole(rest % 60, 2);
  return `${padWhole(year, 4)}-${padWhole(month, 2)}-${padWhole(day, 2)}T${hours}:${minutes}:${secs}.${padWhole(millis, 3)}Z`;
}

const DIGITS_ONLY = /^\d+$/;

/** Orders numeric entity ids numerically (matching Rust `u64`), falling back to code-unit order. */
function compareEntityIds(a: EntityId, b: EntityId): number {
  if (DIGITS_ONLY.test(a) && DIGITS_ONLY.test(b)) {
    const diff = BigInt(a) - BigInt(b);
    return diff < 0n ? -1 : diff > 0n ? 1 : 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function joinCsv(header: string, rows: readonly string[]): string {
  return `${[header, ...rows].join('\n')}\n`;
}

/** Everything `accountId` has done, oldest first within each file (`export_account`). */
export function exportAccount(state: PaperEngineState, accountId: EntityId): PaperExport {
  const orders = state.orders
    .filter((order) => order.accountId === accountId)
    .sort((a, b) => a.createdAt - b.createdAt || compareEntityIds(a.id, b.id));

  const fills = state.fills
    .filter((fill) => fill.accountId === accountId)
    .sort((a, b) => a.at - b.at || compareEntityIds(a.id, b.id));

  const trades = state.closedTrades
    .filter((trade) => trade.accountId === accountId)
    .sort((a, b) => a.exitAt - b.exitAt || compareEntityIds(a.id, b.id));

  return {
    orderRows: orders.length,
    fillRows: fills.length,
    tradeRows: trades.length,
    orders: joinCsv(
      ORDERS_HEADER,
      orders.map(
        (order) =>
          `${order.id},${quoteCsvField(order.instrument.symbol)},${order.side},${order.type},${plainNumber(order.quantity)},${plainNumber(order.filledQuantity)},${order.status},${formatIso8601Ms(order.createdAt)}`,
      ),
    ),
    fills: joinCsv(
      FILLS_HEADER,
      fills.map(
        (fill) =>
          `${fill.id},${fill.orderId},${quoteCsvField(fill.instrument.symbol)},${fill.side},${plainNumber(fill.quantity)},${plainNumber(fill.price)},${plainNumber(fill.commission)},${fill.priceSource},${formatIso8601Ms(fill.at)}`,
      ),
    ),
    trades: joinCsv(
      TRADES_HEADER,
      trades.map(
        (trade) =>
          `${trade.id},${quoteCsvField(trade.instrument.symbol)},${trade.side},${plainNumber(trade.quantity)},${plainNumber(trade.entryPrice)},${plainNumber(trade.exitPrice)},${plainNumber(trade.grossPnl)},${plainNumber(trade.commission)},${plainNumber(closedTradeNetPnl(trade))},${formatIso8601Ms(trade.entryAt)},${formatIso8601Ms(trade.exitAt)}`,
      ),
    ),
  };
}
