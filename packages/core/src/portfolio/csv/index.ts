// Ported from DegenView src/model/portfolio/csv.rs (GPL-3.0-only).
// Portfolio CSV: the app's own transaction export and import, and the holdings and history
// exports. Pure text in, preview out: nothing here touches the ledger. The CoinMarketCap reader
// of csv.rs is not here: the protocol's import takes the app's own format only.
//
// Differences from DegenView, for the protocol's shapes: a row's asset is a market (`asset_id` is
// written `Binance:BTCUSDT`, as DegenView keys it, and read back as the market of the `source`
// column with the symbol after the colon); errors and warnings carry their line apart from the
// message; and notes and an external id that are empty are absent, not empty text.

import { type EpochMs, SOURCE_DISPLAY_NAMES, SOURCE_IDS, type SourceId } from '@md/protocol/base';
import type {
  ImportProblem,
  Portfolio,
  PortfolioCurrency,
  PortfolioHolding,
  PortfolioTransaction,
  PortfolioTransactionType,
  ValuationSnapshot,
} from '@md/protocol/portfolio';
import {
  civilFromDays,
  daysFromCivil,
  divEuclid,
  parseDecimalText,
  remEuclid,
} from '../../format/index.ts';
import { plainNumber } from '../../paper/types/index.ts';
import { currencyCode, PORTFOLIO_CURRENCIES } from '../format/index.ts';

export const HEADER =
  'portfolio,asset_id,symbol,name,source,type,quantity,price,currency,fee,fee_currency,date,notes,external_id';
export const HOLDINGS_HEADER =
  'portfolio,asset_id,symbol,quantity,average_cost,current_price,current_value,realized_pnl,unrealized_pnl,as_of';
export const HISTORY_HEADER =
  'portfolio_id,timestamp,value,net_contributions,realized_pnl,unrealized_pnl,is_complete';

const REQUIRED_COLUMNS = [
  'portfolio',
  'asset_id',
  'symbol',
  'source',
  'type',
  'quantity',
  'currency',
  'date',
] as const;

/** A transaction a file holds, for the portfolio its row names, and the line it is on. */
export interface ImportedTransaction {
  readonly line: number;
  readonly transaction: Omit<PortfolioTransaction, 'id' | 'revision' | 'createdAt' | 'updatedAt'>;
}

/** What an import is about to write, with the problems found. Errors block it; warnings don't. */
export interface CsvPreview {
  readonly transactions: ImportedTransaction[];
  readonly errors: ImportProblem[];
  readonly warnings: ImportProblem[];
}

function failed(message: string): CsvPreview {
  return { transactions: [], errors: [{ message }], warnings: [] };
}

// MARK: Names

const TYPE_NAMES: Readonly<Record<PortfolioTransactionType, string>> = {
  buy: 'Buy',
  sell: 'Sell',
  transfer_in: 'Transfer In',
  transfer_out: 'Transfer Out',
  reward: 'Reward',
  staking_reward: 'Staking Reward',
  airdrop: 'Airdrop',
  mining: 'Mining',
  interest: 'Interest',
  fee: 'Fee',
  adjustment: 'Adjustment',
};

/** Every transaction type, in DegenView's order (`ALL_TYPES`). */
export const ALL_TYPES = Object.keys(TYPE_NAMES) as PortfolioTransactionType[];

/** The name a transaction type has in files and on screen. */
export function typeName(type: PortfolioTransactionType): string {
  return TYPE_NAMES[type];
}

export function parseType(text: string): PortfolioTransactionType | undefined {
  return ALL_TYPES.find((type) => TYPE_NAMES[type] === text);
}

/** The source a display name names, exactly as the export writes it. */
export function parseSource(text: string): SourceId | undefined {
  return SOURCE_IDS.find((source) => SOURCE_DISPLAY_NAMES[source] === text);
}

export function parseCurrency(text: string): PortfolioCurrency | undefined {
  return PORTFOLIO_CURRENCIES.find((currency) => currencyCode(currency) === text);
}

// MARK: Records

/**
 * Splits CSV text into records of fields. Quotes may span lines; `""` is a literal quote; blank
 * lines are skipped. CRLF and LF both end a record.
 */
export function parseRecords(text: string): string[][] {
  const records: string[][] = [];
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  const finish = () => {
    fields.push(field);
    field = '';
    const record = fields;
    fields = [];
    // A line with nothing on it is not a record.
    if (!(record.length === 1 && record[0] === '')) records.push(record);
  };
  const characters = [...text];
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index];
    const next = characters[index + 1];
    if (character === '"') {
      if (quoted && next === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      fields.push(field);
      field = '';
    } else if (character === '\r' && !quoted) {
      if (next === '\n') index += 1;
      finish();
    } else if (character === '\n' && !quoted) {
      finish();
    } else {
      field += character;
    }
  }
  if (field !== '' || fields.length > 0) finish();
  return records;
}

/** Quotes a field only when it has to be. */
export function escapeField(value: string): string {
  return /[,"\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** How a cell begins that a spreadsheet reads as a formula (OWASP's list). */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * A text cell as the exports write it (a name, a symbol, a note: text a token's issuer or an
 * imported file may have written): one a spreadsheet would run as a formula (`=HYPERLINK(…)`,
 * `@SUM(…)`, `-2+3`, a tab or a carriage return first) gets an apostrophe in front, so it opens
 * as text. Numbers are never text cells: a negative one keeps its sign. The import takes the
 * apostrophe off again (`textCell`).
 */
export function textField(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

/** A text cell as `textField` wrote it, read back: without the apostrophe it put in front. */
export function textCell(value: string): string {
  return value.startsWith("'") && FORMULA_START.test(value.slice(1)) ? value.slice(1) : value;
}

function row(fields: readonly string[]): string {
  return fields.map(escapeField).join(',');
}

/** A number as Rust's `{}` writes an `f64`. */
function number(value: number): string {
  return plainNumber(value);
}

// MARK: Dates

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function digitsValue(text: string): number | undefined {
  return /^[+-]?\d+$/.test(text) ? Number(text) : undefined;
}

/** Splits the clock from its `Z` / `±hh:mm` / `±hhmm` suffix; the offset is in seconds. */
function splitOffset(rest: string): readonly [string, number] | undefined {
  if (rest.endsWith('Z') || rest.endsWith('z')) return [rest.slice(0, -1), 0];
  const index = Math.max(rest.lastIndexOf('+'), rest.lastIndexOf('-'));
  if (index === -1) return undefined;
  const clock = rest.slice(0, index);
  const suffix = rest.slice(index);
  const sign = suffix.startsWith('-') ? -1 : 1;
  const digits = suffix.slice(1).replaceAll(':', '');
  if (!/^\d{4}$/.test(digits)) return undefined;
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2));
  return [clock, sign * (hours * 3_600 + minutes * 60)];
}

/** "2024-03-05T14:30:00Z", "…:00.250Z" or "…:00+02:00" → epoch milliseconds. */
export function parseIso8601(input: string): EpochMs | undefined {
  const text = input.trim();
  const split = text.search(/[Tt]/);
  if (split === -1) return undefined;
  const date = text.slice(0, split);
  const rest = text.slice(split + 1);
  const parts = date.split('-');
  if (parts.length !== 3 || date.length !== 10) return undefined;
  const [year, month, day] = parts.map(digitsValue);
  if (year === undefined || month === undefined || day === undefined) return undefined;
  const offset = splitOffset(rest);
  if (offset === undefined) return undefined;
  const [withFraction, offsetSecs] = offset;
  const dot = withFraction.indexOf('.');
  const clock = dot === -1 ? withFraction : withFraction.slice(0, dot);
  const fraction = dot === -1 ? undefined : withFraction.slice(dot + 1);
  const hms = clock.split(':');
  if (hms.length !== 3 || clock.length !== 8) return undefined;
  const [hour, minute, second] = hms.map(digitsValue);
  if (hour === undefined || minute === undefined || second === undefined) return undefined;
  let millis = 0;
  if (fraction !== undefined) {
    if (!/^\d+$/.test(fraction)) return undefined;
    millis = Number(fraction.padEnd(3, '0').slice(0, 3));
  }
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return undefined;
  }
  const seconds =
    daysFromCivil(year, month, day) * 86_400 + hour * 3_600 + minute * 60 + second - offsetSecs;
  return seconds * 1_000 + millis;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/** Epoch milliseconds → "2024-03-05T14:30:00.250Z". */
export function formatIso8601(epochMs: EpochMs): string {
  const seconds = divEuclid(epochMs, 1_000);
  const millis = remEuclid(epochMs, 1_000);
  const [year, month, day] = civilFromDays(divEuclid(seconds, 86_400));
  const rest = remEuclid(seconds, 86_400);
  const clock = [Math.floor(rest / 3_600), Math.floor((rest % 3_600) / 60), rest % 60]
    .map((part) => pad(part, 2))
    .join(':');
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}T${clock}.${pad(millis, 3)}Z`;
}

function formatIso8601Seconds(epochMs: EpochMs): string {
  return `${formatIso8601(epochMs).slice(0, 19)}Z`;
}

// MARK: Export

/** The `asset_id` of a market, as DegenView keys an asset: `Binance:BTCUSDT`. */
function assetId(source: SourceId, symbol: string): string {
  return `${SOURCE_DISPLAY_NAMES[source]}:${symbol}`;
}

export function exportTransactions(
  transactions: readonly PortfolioTransaction[],
  portfolios: readonly Portfolio[],
): string {
  const sorted = transactions.toSorted((a, b) => a.time - b.time);
  const lines = [HEADER];
  for (const transaction of sorted) {
    const portfolio = portfolios.find((each) => each.id === transaction.portfolioId);
    const { asset } = transaction;
    lines.push(
      row([
        textField(portfolio?.name ?? ''),
        assetId(asset.market.source, asset.market.symbol),
        textField(asset.symbol),
        textField(asset.name),
        SOURCE_DISPLAY_NAMES[asset.market.source],
        typeName(transaction.type),
        number(transaction.quantity),
        transaction.price === undefined ? '' : number(transaction.price),
        currencyCode(transaction.priceCurrency),
        number(transaction.fee),
        currencyCode(transaction.feeCurrency),
        formatIso8601(transaction.time),
        textField(transaction.notes ?? ''),
        textField(transaction.externalId ?? ''),
      ]),
    );
  }
  return lines.join('\n');
}

export function exportHoldings(
  holdings: readonly PortfolioHolding[],
  portfolioName: string,
  timestampMs: EpochMs,
): string {
  const stamp = formatIso8601Seconds(timestampMs);
  const optional = (value: number | undefined) => (value === undefined ? '' : number(value));
  const lines = [HOLDINGS_HEADER];
  for (const holding of holdings) {
    lines.push(
      row([
        textField(portfolioName),
        assetId(holding.asset.market.source, holding.asset.market.symbol),
        textField(holding.asset.symbol),
        number(holding.quantity),
        number(holding.averageCost),
        optional(holding.price),
        optional(holding.value),
        number(holding.realizedPnl),
        optional(holding.unrealizedPnl),
        stamp,
      ]),
    );
  }
  return lines.join('\n');
}

export function exportHistory(
  portfolioId: string,
  snapshots: readonly ValuationSnapshot[],
): string {
  const sorted = snapshots.toSorted((a, b) => a.time - b.time);
  const lines = [HISTORY_HEADER];
  for (const snapshot of sorted) {
    lines.push(
      [
        escapeField(textField(portfolioId)),
        formatIso8601Seconds(snapshot.time),
        number(snapshot.value),
        number(snapshot.netContributions),
        number(snapshot.realizedPnl),
        number(snapshot.unrealizedPnl),
        String(snapshot.complete),
      ].join(','),
    );
  }
  return lines.join('\n');
}

// MARK: Import

function positive(text: string): number | undefined {
  const value = decimal(text);
  return value !== undefined && value > 0 ? value : undefined;
}

/** A number as Rust's `str::parse::<f64>` reads one: digits, a point, an exponent; no blanks. */
function decimal(text: string): number | undefined {
  return parseDecimalText(text);
}

/** The symbol of an `asset_id`: what follows `Source:`, or the whole id without one. */
function assetSymbol(id: string): string {
  const colon = id.indexOf(':');
  return colon === -1 ? id : id.slice(colon + 1);
}

/**
 * Reads the app's own transaction export. Every row is checked; a bad row is an error and is left
 * out, so the preview shows everything wrong at once. Rows name their portfolio by name.
 */
export function previewCsv(csv: string, portfolios: readonly Portfolio[]): CsvPreview {
  const records = parseRecords(csv);
  const header = records[0];
  if (header === undefined) return failed('The CSV is empty.');
  const indexes = new Map<string, number>();
  header.forEach((name, index) => {
    const key = name.toLowerCase();
    if (!indexes.has(key)) indexes.set(key, index);
  });
  const missing = REQUIRED_COLUMNS.filter((name) => !indexes.has(name));
  if (missing.length > 0) return failed(`Missing columns: ${missing.join(', ')}.`);

  const transactions: ImportedTransaction[] = [];
  const errors: ImportProblem[] = [];
  const warnings: ImportProblem[] = [];
  records.slice(1).forEach((record, offset) => {
    const line = offset + 2;
    const value = (name: string) => {
      const index = indexes.get(name);
      return index === undefined ? '' : (record[index] ?? '');
    };
    const error = (message: string) => errors.push({ line, message: `Line ${line}: ${message}` });
    const wanted = textCell(value('portfolio')).trim().toLowerCase();
    const named = portfolios.filter((portfolio) => portfolio.name.trim().toLowerCase() === wanted);
    const portfolio = named[0];
    if (portfolio === undefined) {
      error('unknown portfolio.');
      return;
    }
    if (named.length > 1) {
      // Which one the rows belong to cannot be told from the name.
      error(`more than one portfolio is named "${value('portfolio')}".`);
      return;
    }
    const source = parseSource(value('source'));
    const type = parseType(value('type'));
    const quantity = positive(value('quantity'));
    const currency = parseCurrency(value('currency'));
    const time = parseIso8601(value('date'));
    if (
      source === undefined ||
      type === undefined ||
      quantity === undefined ||
      currency === undefined ||
      time === undefined
    ) {
      error('invalid source, type, quantity, currency, or ISO-8601 date.');
      return;
    }
    if (value('asset_id').trim() === '') {
      error('missing asset_id.');
      return;
    }
    const priceText = value('price');
    const price = decimal(priceText);
    if (priceText.trim() !== '' && (price === undefined || price < 0)) {
      error('the price is not a number of zero or more.');
      return;
    }
    const feeText = value('fee');
    const fee = decimal(feeText);
    if (feeText.trim() !== '' && (fee === undefined || fee < 0)) {
      error('the fee is not a number of zero or more.');
      return;
    }
    if ((type === 'buy' || type === 'sell') && price === undefined) {
      error('a buy or a sell needs a price.');
      return;
    }
    const feeCurrency = parseCurrency(value('fee_currency')) ?? currency;
    if (fee !== undefined && fee !== 0 && feeCurrency !== currency) {
      error('the fee must be in the currency of the price.');
      return;
    }
    const symbol = textCell(value('symbol'));
    const name = value('name') === '' ? symbol : textCell(value('name'));
    const notes = textCell(value('notes')).trim();
    const externalId = textCell(value('external_id'));
    transactions.push({
      line,
      transaction: {
        portfolioId: portfolio.id,
        asset: {
          market: { source, symbol: assetSymbol(value('asset_id').trim()) },
          symbol,
          name,
          quoteCurrency: currency,
        },
        type,
        quantity,
        ...(price === undefined ? {} : { price }),
        priceCurrency: currency,
        fee: fee ?? 0,
        feeCurrency,
        time,
        ...(notes === '' ? {} : { notes }),
        source: 'csv',
        ...(externalId === '' ? {} : { externalId }),
      },
    });
    if (externalId === '') {
      warnings.push({
        line,
        message: `Line ${line}: no external_id; repeat imports cannot be deduplicated reliably.`,
      });
    }
  });
  return { transactions, errors, warnings };
}
