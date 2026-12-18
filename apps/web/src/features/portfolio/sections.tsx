// Ported from DegenView src/ui/portfolio/{overview,holdings.rs,transactions.rs,statistics}
// (the four sections and what each shows) and docs/portfolio-page.md (GPL-3.0-only).
// The Overview (the value, the day's move, the profit, the value chart, the largest holdings and
// the best and worst), Holdings (every open position priced, then the closed ones), Transactions
// (the ledger, newest first, each editable) and Statistics (the figures, the value range, profit by
// asset, the win rate and the activity). Green and red say gain and loss, and nothing else.

import { zonedTimestamp } from '@md/core/format';
import type { PortfolioValueFormatter, Tone } from '@md/core/portfolio/format';
import { DEFAULT_HISTORY_RANGE, pnlBars, totalPnl } from '@md/core/portfolio/statistics';
import {
  assetDisplayTicker,
  holdingDayChangePercent,
  holdingPnlPercent,
  holdingTotalPnl,
} from '@md/core/portfolio/types';
import {
  type Portfolio,
  type PortfolioHistoryRange,
  type PortfolioHoldings,
  type PortfolioSelection,
  type PortfolioStatistics,
  type PortfolioTransaction,
  PortfolioHistoryRange as Ranges,
} from '@md/protocol/portfolio';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { cx } from '../../ui/cx.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { useTimeZone } from '../settings/zone.ts';
import {
  CURRENCY_LABELS,
  failureMessage,
  historyQuery,
  PORTFOLIO_KEY,
  statisticsQuery,
  transactionsQuery,
} from './api.ts';
import { TransactionEditor } from './TransactionEditor.tsx';
import { ValueChart } from './ValueChart.tsx';

function toneClass(tone: Tone | undefined): string {
  if (tone === 'gain') return 'text-up';
  if (tone === 'loss') return 'text-down';
  return 'text-text';
}

function Figure({
  label,
  value,
  tone,
  note,
}: {
  readonly label: string;
  readonly value: string;
  readonly tone?: string;
  readonly note?: string | undefined;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-caption text-text-secondary">{label}</dt>
      <dd className={cx('truncate font-semibold tabular-nums', tone ?? 'text-text')}>{value}</dd>
      {note === undefined ? null : (
        <dd className="truncate text-caption text-text-secondary tabular-nums">{note}</dd>
      )}
    </div>
  );
}

function Quiet({ children }: { readonly children: ReactNode }) {
  return <p className="py-6 text-center text-text-secondary">{children}</p>;
}

function Failure({ error, onRetry }: { readonly error: unknown; readonly onRetry: () => void }) {
  const m = useMessages();
  return (
    <div className="flex flex-col items-start gap-2 py-4">
      <p className="text-text-secondary">{failureMessage(error, m)}</p>
      <Button onClick={onRetry}>{m.common.tryAgain}</Button>
    </div>
  );
}

function signedPercentOf(
  format: PortfolioValueFormatter,
  fraction: number | undefined,
): string | undefined {
  return fraction === undefined ? undefined : format.signedPercent(fraction, 2);
}

// MARK: Overview

export function Overview({
  selection,
  holdings,
  format,
  timeZone,
}: {
  readonly selection: PortfolioSelection;
  readonly holdings: PortfolioHoldings;
  readonly format: PortfolioValueFormatter;
  readonly timeZone: string;
}) {
  const m = useMessages();
  const api = useApi();
  const [range, setRange] = useState<PortfolioHistoryRange>(DEFAULT_HISTORY_RANGE);
  const statistics = useQuery(statisticsQuery(api, selection));
  const history = useQuery(historyQuery(api, selection, range, timeZone));
  const stats = statistics.data;
  const top = holdings.holdings.slice(0, 5);
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3 p-4">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Figure
            label={m.portfolio.overview.value}
            value={stats === undefined ? '—' : format.money(stats.totalValue)}
          />
          <Figure
            label={m.portfolio.overview.change24h}
            value={
              stats?.dayChange === undefined ? '—' : format.signedMoney(stats.dayChange.amount)
            }
            tone={toneClass(format.tone(stats?.dayChange?.amount))}
            note={signedPercentOf(format, stats?.dayChange?.percentage)}
          />
          <Figure
            label={m.portfolio.overview.totalProfit}
            value={stats === undefined ? '—' : format.signedMoney(totalPnl(stats))}
            tone={toneClass(format.tone(stats === undefined ? undefined : totalPnl(stats)))}
          />
          <Figure
            label={m.portfolio.overview.unrealized}
            value={stats === undefined ? '—' : format.signedMoney(stats.unrealizedPnl)}
            tone={toneClass(format.tone(stats?.unrealizedPnl))}
            note={signedPercentOf(format, stats?.unrealizedPercent)}
          />
        </dl>
        {statistics.isError ? (
          <StatusMessage tone="error">{failureMessage(statistics.error, m)}</StatusMessage>
        ) : null}
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{m.portfolio.overview.value}</h2>
          <Segmented
            label={m.portfolio.overview.historyRangeLabel}
            value={range}
            options={Ranges.options.map((each) => ({
              value: each,
              label: m.portfolio.historyRanges[each],
            }))}
            onChange={setRange}
          />
        </div>
        {history.isPending ? (
          <div className="flex h-48 items-center justify-center">
            <LoadingIndicator size={24} label={m.portfolio.overview.loadingHistory} />
          </div>
        ) : history.isError ? (
          <Failure error={history.error} onRetry={() => void history.refetch()} />
        ) : history.data.points.length < 2 ? (
          <Quiet>
            {history.data.rebuilding
              ? m.portfolio.overview.buildingHistory
              : holdings.priceStatus === 'unavailable'
                ? // Amounts the rates cannot convert make no history: the card says so (F-20).
                  m.portfolio.priceStatus.unavailable(CURRENCY_LABELS[holdings.currency])
                : m.portfolio.overview.emptyHistory}
          </Quiet>
        ) : (
          <ValueChart
            points={history.data.points}
            currency={holdings.currency}
            format={format}
            intraday={range === '1d'}
            timeZone={timeZone}
          />
        )}
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="flex flex-col gap-2 p-4">
          <h2 className="font-semibold">{m.portfolio.overview.largestHoldings}</h2>
          {top.length === 0 ? (
            <Quiet>{m.portfolio.overview.noHoldingsYet}</Quiet>
          ) : (
            <ul className="flex flex-col">
              {top.map((holding) => (
                <li
                  key={`${holding.asset.market.source}:${holding.asset.market.symbol}`}
                  className="flex items-center gap-2 border-b border-separator py-2 last:border-b-0"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {assetDisplayTicker(holding.asset)}
                  </span>
                  <span className="tabular-nums">
                    {holding.value === undefined
                      ? m.portfolio.overview.noPrice
                      : format.money(holding.value)}
                  </span>
                  <span className="w-16 text-end text-caption text-text-secondary tabular-nums">
                    {format.percent(holding.allocation, 1)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="flex flex-col gap-2 p-4">
          <h2 className="font-semibold">{m.portfolio.overview.bestAndWorst}</h2>
          {stats?.best === undefined || stats.worst === undefined ? (
            <Quiet>{m.portfolio.overview.resultsWhenPriced}</Quiet>
          ) : (
            <dl className="grid grid-cols-2 gap-3">
              <Figure
                label={m.portfolio.overview.bestAsset(assetDisplayTicker(stats.best.asset))}
                value={format.signedMoney(stats.best.totalPnl)}
                tone={toneClass(format.tone(stats.best.totalPnl))}
                note={signedPercentOf(format, stats.best.pnlPercent)}
              />
              <Figure
                label={m.portfolio.overview.worstAsset(assetDisplayTicker(stats.worst.asset))}
                value={format.signedMoney(stats.worst.totalPnl)}
                tone={toneClass(format.tone(stats.worst.totalPnl))}
                note={signedPercentOf(format, stats.worst.pnlPercent)}
              />
            </dl>
          )}
        </Card>
      </div>
    </div>
  );
}

// MARK: Holdings

export function Holdings({
  holdings,
  format,
}: {
  readonly holdings: PortfolioHoldings;
  readonly format: PortfolioValueFormatter;
}) {
  const m = useMessages();
  const total = holdings.holdings.reduce((sum, holding) => sum + (holding.value ?? 0), 0);
  const profit = holdings.holdings.reduce((sum, holding) => sum + (holding.unrealizedPnl ?? 0), 0);
  return (
    <div className="flex flex-col gap-4">
      <Card className="p-4">
        <dl className="grid grid-cols-2 gap-3">
          <Figure label={m.portfolio.holdings.holdingsValue} value={format.money(total)} />
          <Figure
            label={m.portfolio.holdings.openProfit}
            value={format.signedMoney(profit)}
            tone={toneClass(format.tone(profit))}
          />
        </dl>
      </Card>
      {holdings.holdings.length === 0 ? (
        <Quiet>{m.portfolio.holdings.empty}</Quiet>
      ) : (
        <div className="overflow-x-auto rounded-card border border-card-border">
          <table className="w-full min-w-[640px] text-start">
            <thead className="text-caption text-text-secondary">
              <tr>
                <th className="px-3 py-2 font-normal">{m.portfolio.holdings.columns.asset}</th>
                <th className="px-3 py-2 text-end font-normal">
                  {m.portfolio.holdings.columns.quantity}
                </th>
                <th className="px-3 py-2 text-end font-normal">
                  {m.portfolio.holdings.columns.price}
                </th>
                <th className="px-3 py-2 text-end font-normal">
                  {m.portfolio.holdings.columns.change24h}
                </th>
                <th className="px-3 py-2 text-end font-normal">
                  {m.portfolio.holdings.columns.value}
                </th>
                <th className="px-3 py-2 text-end font-normal">
                  {m.portfolio.holdings.columns.share}
                </th>
                <th className="px-3 py-2 text-end font-normal">
                  {m.portfolio.holdings.columns.profit}
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {holdings.holdings.map((holding) => {
                const day = holdingDayChangePercent(holding);
                const pnl = holdingTotalPnl(holding);
                const pnlPercent = holdingPnlPercent(holding);
                return (
                  <tr
                    key={`${holding.asset.market.source}:${holding.asset.market.symbol}`}
                    className="h-13 border-t border-separator"
                  >
                    <td className="px-3 py-2">
                      <div className="font-medium">{assetDisplayTicker(holding.asset)}</div>
                      <div className="max-w-48 truncate text-caption text-text-secondary">
                        {holding.asset.name}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-end">{format.quantity(holding.quantity)}</td>
                    <td className="px-3 py-2 text-end">
                      {holding.price === undefined
                        ? m.portfolio.overview.noPrice
                        : format.price(holding.price)}
                      {holding.priceStale && holding.price !== undefined ? (
                        <div className="text-caption text-caution">
                          {m.portfolio.holdings.notCurrent}
                        </div>
                      ) : null}
                    </td>
                    <td className={cx('px-3 py-2 text-end', toneClass(format.tone(day)))}>
                      {day === undefined ? '—' : format.signedPercent(day, 2)}
                    </td>
                    <td className="px-3 py-2 text-end">
                      {holding.value === undefined ? '—' : format.money(holding.value)}
                    </td>
                    <td className="px-3 py-2 text-end">{format.percent(holding.allocation, 1)}</td>
                    <td className={cx('px-3 py-2 text-end', toneClass(format.tone(pnl)))}>
                      {pnl === undefined ? '—' : format.signedMoney(pnl)}
                      {pnlPercent === undefined ? null : (
                        <div className="text-caption">{format.signedPercent(pnlPercent, 2)}</div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {holdings.closedPositions.length === 0 ? null : (
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold">{m.portfolio.holdings.closedPositions}</h2>
          <ul className="flex flex-col rounded-card border border-card-border px-3">
            {holdings.closedPositions.map((position) => (
              <li
                key={`${position.asset.market.source}:${position.asset.market.symbol}`}
                className="flex items-center gap-2 border-b border-separator py-2 last:border-b-0"
              >
                <span className="min-w-0 flex-1 truncate">
                  {assetDisplayTicker(position.asset)}
                </span>
                <span className={cx('tabular-nums', toneClass(format.tone(position.realizedPnl)))}>
                  {format.signedMoney(position.realizedPnl)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// MARK: Transactions

function TransactionRow({
  transaction,
  portfolio,
  format,
  now,
}: {
  readonly transaction: PortfolioTransaction;
  readonly portfolio: Portfolio;
  readonly format: PortfolioValueFormatter;
  readonly now: () => number;
}) {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useMutation({
    mutationFn: () =>
      api.call(API_ROUTES.portfolio.removeTransaction, {
        params: { id: portfolio.id, transactionId: transaction.id },
        query: { revision: transaction.revision },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY });
      setDeleting(false);
    },
  });
  const zone = useTimeZone();
  const [day, clock] = zonedTimestamp(transaction.time, zone).split(' ');
  const total =
    transaction.price === undefined ? undefined : transaction.quantity * transaction.price;
  const adds =
    transaction.type !== 'sell' &&
    transaction.type !== 'transfer_out' &&
    transaction.type !== 'fee';
  const typeLabel = m.portfolio.transactionTypes[transaction.type];
  return (
    <li
      aria-label={`${typeLabel} ${transaction.asset.symbol}`}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-separator px-3 py-2 last:border-b-0"
    >
      <div className="w-24 shrink-0 text-caption">
        <div>{day}</div>
        <div className="text-text-secondary">{clock}</div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{transaction.asset.symbol}</div>
        <div className="truncate text-caption text-text-secondary">
          {typeLabel}
          {transaction.notes === undefined ? '' : ` · ${transaction.notes}`}
        </div>
      </div>
      <div className="text-end tabular-nums">
        <div>{format.quantity(transaction.quantity, adds ? 'plus' : 'minus')}</div>
        <div className="text-caption text-text-secondary">
          {transaction.price === undefined
            ? m.portfolio.overview.noPrice
            : `@ ${format.price(transaction.price)}`}
          {transaction.fee === 0
            ? ''
            : m.portfolio.transactions.feeSuffix(format.money(transaction.fee))}
        </div>
      </div>
      <div className="w-24 text-end tabular-nums">
        {total === undefined ? '—' : format.money(total)}
      </div>
      <div className="flex gap-1">
        <Button
          tone="quiet"
          aria-label={m.portfolio.transactions.editAria(typeLabel, transaction.asset.symbol)}
          icon={<Pencil size={14} aria-hidden />}
          onClick={() => setEditing(true)}
        />
        <Button
          tone="quiet"
          aria-label={m.portfolio.transactions.deleteAria(typeLabel, transaction.asset.symbol)}
          icon={<Trash2 size={14} aria-hidden />}
          onClick={() => setDeleting(true)}
        />
      </div>
      {editing ? (
        <TransactionEditor
          portfolioId={portfolio.id}
          baseCurrency={portfolio.baseCurrency}
          transaction={transaction}
          open={editing}
          onOpenChange={setEditing}
          now={now}
        />
      ) : null}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={m.portfolio.transactions.deleteTitle}
        message={
          remove.isError ? failureMessage(remove.error, m) : m.portfolio.transactions.deleteMessage
        }
        action={m.common.delete}
        destructive
        busy={remove.isPending}
        onAction={() => remove.mutate()}
      />
    </li>
  );
}

export function Transactions({
  portfolios,
  format,
  now,
}: {
  /** The portfolios whose ledgers are shown. */
  readonly portfolios: readonly Portfolio[];
  readonly format: PortfolioValueFormatter;
  readonly now: () => number;
}) {
  const m = useMessages();
  const api = useApi();
  const ledgers = useQueries({
    queries: portfolios.map((portfolio) => transactionsQuery(api, portfolio.id)),
  });
  const failed = ledgers.find((query) => query.isError);
  if (ledgers.some((query) => query.isPending)) {
    return (
      <div className="flex justify-center py-8">
        <LoadingIndicator size={24} label={m.portfolio.transactions.loading} />
      </div>
    );
  }
  if (failed !== undefined) {
    return <Failure error={failed.error} onRetry={() => void failed.refetch()} />;
  }
  const rows = ledgers
    .flatMap((query) => query.data?.transactions ?? [])
    .toSorted((a, b) => b.time - a.time || b.createdAt - a.createdAt);
  if (rows.length === 0) return <Quiet>{m.portfolio.transactions.empty}</Quiet>;
  const buys = rows.filter((each) => each.type === 'buy').length;
  const sells = rows.filter((each) => each.type === 'sell').length;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-caption text-text-secondary">
        {m.portfolio.transactions.summary(rows.length, buys, sells)}
      </p>
      <ul
        aria-label={m.portfolio.transactions.listAria}
        className="rounded-card border border-card-border"
      >
        {rows.map((transaction) => {
          const portfolio = portfolios.find((each) => each.id === transaction.portfolioId);
          return portfolio === undefined ? null : (
            <TransactionRow
              key={transaction.id}
              transaction={transaction}
              portfolio={portfolio}
              format={format}
              now={now}
            />
          );
        })}
      </ul>
    </div>
  );
}

// MARK: Statistics

function PnlByAsset({
  statistics,
  format,
}: {
  readonly statistics: PortfolioStatistics;
  readonly format: PortfolioValueFormatter;
}) {
  const m = useMessages();
  const layout = pnlBars(statistics.assetResults);
  if (statistics.assetResults.length === 0)
    return <Quiet>{m.portfolio.statistics.profitByAssetEmpty}</Quiet>;
  return (
    <ul aria-label={m.portfolio.statistics.profitByAsset} className="flex flex-col gap-2">
      {statistics.assetResults.map((result, index) => {
        const bar = layout.bars[index];
        return (
          <li
            key={`${result.asset.market.source}:${result.asset.market.symbol}`}
            className="grid grid-cols-[5rem_1fr_7rem] items-center gap-2"
          >
            <span className="truncate font-medium">{assetDisplayTicker(result.asset)}</span>
            <span className="relative h-2 rounded-full bg-well">
              {bar === undefined ? null : (
                <span
                  className={cx(
                    'absolute top-0 h-2 rounded-full',
                    bar.isGain ? 'bg-up' : 'bg-down',
                  )}
                  style={{ left: `${bar.start * 100}%`, width: `${bar.length * 100}%` }}
                />
              )}
            </span>
            <span className={cx('text-end tabular-nums', toneClass(format.tone(result.totalPnl)))}>
              {format.signedMoney(result.totalPnl)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function Statistics({
  selection,
  format,
}: {
  readonly selection: PortfolioSelection;
  readonly format: PortfolioValueFormatter;
}) {
  const m = useMessages();
  const api = useApi();
  const zone = useTimeZone();
  const query = useQuery(statisticsQuery(api, selection));
  if (query.isPending) {
    return (
      <div className="flex justify-center py-8">
        <LoadingIndicator size={24} label={m.portfolio.statistics.loading} />
      </div>
    );
  }
  if (query.isError) return <Failure error={query.error} onRetry={() => void query.refetch()} />;
  const stats = query.data;
  const total = totalPnl(stats);
  const decided = stats.winners + stats.losers;
  const date = (time: number) => zonedTimestamp(time, zone).slice(0, 10);
  return (
    <div className="flex flex-col gap-4">
      <Card className="p-4">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Figure
            label={m.portfolio.overview.totalProfit}
            value={format.signedMoney(total)}
            tone={toneClass(format.tone(total))}
          />
          <Figure
            label={m.portfolio.overview.unrealized}
            value={format.signedMoney(stats.unrealizedPnl)}
            tone={toneClass(format.tone(stats.unrealizedPnl))}
            note={signedPercentOf(format, stats.unrealizedPercent)}
          />
          <Figure
            label={m.portfolio.statistics.realized}
            value={format.signedMoney(stats.realizedPnl)}
            tone={toneClass(format.tone(stats.realizedPnl))}
          />
          <Figure
            label={m.portfolio.overview.change24h}
            value={stats.dayChange === undefined ? '—' : format.signedMoney(stats.dayChange.amount)}
            tone={toneClass(format.tone(stats.dayChange?.amount))}
            note={signedPercentOf(format, stats.dayChange?.percentage)}
          />
          <Figure label={m.portfolio.overview.value} value={format.money(stats.totalValue)} />
          <Figure label={m.portfolio.statistics.costBasis} value={format.money(stats.costBasis)} />
          <Figure
            label={m.portfolio.statistics.valueRange}
            value={
              stats.low === undefined || stats.high === undefined
                ? '—'
                : `${format.money(stats.low.value)} – ${format.money(stats.high.value)}`
            }
            note={
              stats.high === undefined
                ? undefined
                : m.portfolio.statistics.highOn(date(stats.high.time))
            }
          />
          <Figure
            label={m.portfolio.statistics.winRate}
            value={decided === 0 ? '—' : format.percent(stats.winners / decided, 0)}
            note={m.portfolio.statistics.wonLost(stats.winners, stats.losers)}
          />
        </dl>
      </Card>
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="font-semibold">{m.portfolio.statistics.profitByAsset}</h2>
        <PnlByAsset statistics={stats} format={format} />
      </Card>
      <Card className="p-4">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Figure
            label={m.portfolio.statistics.transactions}
            value={String(stats.transactionCount)}
          />
          <Figure
            label={m.portfolio.statistics.buysAndSells}
            value={`${stats.buyCount} · ${stats.sellCount}`}
          />
          <Figure label={m.portfolio.statistics.feesPaid} value={format.money(stats.feesPaid)} />
          <Figure
            label={m.portfolio.statistics.firstTransaction}
            value={stats.firstTransactionAt === undefined ? '—' : date(stats.firstTransactionAt)}
          />
        </dl>
      </Card>
    </div>
  );
}
