// Strategy report panel: summary figures, closed trades (newest first, up to 100), and open
// trades, run over the active chart's market and timeframe. No equity curve and no logs tab
// (`docs/pine-ts.md` §5).
import { timestamp } from '@md/core/format';
import { SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import type { ChartConfig } from '@md/protocol/layout';
import type { StrategyReport } from '@md/protocol/pine';
import { ArrowDownRight, ArrowUpRight, Play, TriangleAlert } from 'lucide-react';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { cx } from '../../ui/cx.ts';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import type { PineEditorError } from './errors.ts';
import {
  computeStrategySummary,
  formatCount,
  formatMoney,
  formatPercent,
  formatRatio,
  formatReportPrice,
  formatSignedMoney,
  heldBars,
  openTradeExcursions,
  syntheticFillNotice,
  TRADE_LIMIT,
  tradeDetails,
  visibleClosedTrades,
} from './strategyReport.ts';

export interface StrategyReportPanelProps {
  readonly isStrategy: boolean;
  readonly activeChart: ChartConfig | null;
  readonly running: boolean;
  readonly report: StrategyReport | null;
  readonly barCount: number;
  readonly error: PineEditorError | null;
  readonly onRun: () => void;
}

function moneyTone(value: number): string {
  if (value > 0) return 'text-up';
  if (value < 0) return 'text-down';
  return 'text-text';
}

export function StrategyReportPanel({
  isStrategy,
  activeChart,
  running,
  report,
  barCount,
  error,
  onRun,
}: StrategyReportPanelProps) {
  const m = useMessages();
  const r = m.pineEditor.report;
  if (!isStrategy) {
    return (
      <div className="flex h-full min-h-24 items-center justify-center px-4 py-6 text-center text-text-secondary">
        {r.onlyStrategies}
      </div>
    );
  }

  const contextLabel =
    activeChart === null
      ? r.noActiveChart
      : `${SOURCE_DISPLAY_NAMES[activeChart.market.source]} · ${activeChart.market.symbol} · ${activeChart.timeframe}`;

  const summary = report === null ? null : computeStrategySummary(report);
  const fillNotice = report === null ? null : syntheticFillNotice(report.chart, m);
  const closed = report === null ? null : visibleClosedTrades(report.trades);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator bg-chrome px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2 text-caption text-text-secondary">
          <span className="truncate font-medium text-text">{contextLabel}</span>
          {barCount > 0 ? <span>{r.barsSuffix(formatCount(barCount))}</span> : null}
        </div>
        <Button
          tone="plain"
          busy={running}
          disabled={activeChart === null}
          icon={<Play size={12} aria-hidden />}
          onClick={onRun}
        >
          {r.runReport}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {running && report === null ? (
          <div className="flex h-28 items-center justify-center">
            <LoadingIndicator size={24} label={r.running} />
          </div>
        ) : error !== null && report === null ? (
          <div className="flex flex-col items-start gap-2 rounded-card border border-card-border bg-card p-3">
            <StatusMessage tone="error">{error.message}</StatusMessage>
            <Button tone="plain" disabled={activeChart === null} onClick={onRun}>
              {m.common.tryAgain}
            </Button>
          </div>
        ) : report === null || summary === null || closed === null ? (
          <div className="flex flex-col items-center justify-center gap-2 py-6 text-center text-text-secondary">
            <p>{r.promptRun}</p>
            <Button
              tone="prominent"
              disabled={activeChart === null}
              icon={<Play size={12} aria-hidden />}
              onClick={onRun}
            >
              {r.runReport}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {error === null ? null : <StatusMessage tone="error">{error.message}</StatusMessage>}

            {fillNotice === null ? null : (
              <div className="flex items-start gap-2 rounded-md border border-card-border bg-card px-3 py-2 text-caption text-text-secondary">
                <TriangleAlert size={14} className="mt-0.5 shrink-0 text-caution" aria-hidden />
                <span>{fillNotice}</span>
              </div>
            )}

            {/* Headline & Summary Figures */}
            <Card className="p-3">
              <div className="flex flex-wrap items-baseline gap-2.5 border-b border-separator pb-3">
                <div>
                  <div className="text-caption text-text-secondary">{r.netProfit}</div>
                  <div
                    className={cx(
                      'text-title font-semibold tabular-nums',
                      moneyTone(summary.netProfit),
                    )}
                  >
                    {formatSignedMoney(summary.netProfit)}
                  </div>
                </div>
                <span
                  className={cx(
                    'text-body font-medium tabular-nums',
                    moneyTone(summary.returnFraction),
                  )}
                >
                  {formatPercent(summary.returnFraction, true)}
                </span>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <div className="text-caption text-text-secondary">{r.winRate}</div>
                  <div className="text-body font-medium tabular-nums text-text">
                    {summary.winRate === null ? '\u2014' : formatPercent(summary.winRate, false)}
                  </div>
                  {summary.winRate === null ? null : (
                    <div className="text-caption tabular-nums text-text-tertiary">
                      {r.ofCount(summary.winCount, summary.closedTrades)}
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-caption text-text-secondary">{r.profitFactor}</div>
                  <div className="text-body font-medium tabular-nums text-text">
                    {summary.profitFactor === null ? '\u2014' : formatRatio(summary.profitFactor)}
                  </div>
                </div>
                <div>
                  <div className="text-caption text-text-secondary">{r.maxDrawdown}</div>
                  <div className="text-body font-medium tabular-nums text-text">
                    {formatPercent(summary.maxDrawdownFraction, false)}
                  </div>
                  <div className="text-caption tabular-nums text-text-tertiary">
                    {formatMoney(summary.maxDrawdown)}
                  </div>
                </div>
                <div>
                  <div className="text-caption text-text-secondary">{r.closedTrades}</div>
                  <div className="text-body font-medium tabular-nums text-text">
                    {formatCount(summary.closedTrades)}
                  </div>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3 border-t border-separator pt-3 sm:grid-cols-3">
                <div>
                  <div className="text-caption text-text-tertiary">{r.avgTrade}</div>
                  <div
                    className={cx(
                      'text-body tabular-nums',
                      summary.averageTrade === null
                        ? 'text-text-secondary'
                        : moneyTone(summary.averageTrade),
                    )}
                  >
                    {summary.averageTrade === null
                      ? '\u2014'
                      : formatSignedMoney(summary.averageTrade)}
                  </div>
                </div>
                <div>
                  <div className="text-caption text-text-tertiary">{r.openPnl}</div>
                  <div className={cx('text-body tabular-nums', moneyTone(summary.openProfit))}>
                    {formatSignedMoney(summary.openProfit)}
                  </div>
                </div>
                <div>
                  <div className="text-caption text-text-tertiary">{r.finalEquity}</div>
                  <div className="text-body tabular-nums text-text-secondary">
                    {formatMoney(summary.finalEquity)}
                  </div>
                </div>
              </div>
            </Card>

            {/* Open Trades */}
            {report.openTrades.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <h3 className="text-caption font-medium text-text-secondary">
                  {r.openTradesHeading(report.openTrades.length)}
                </h3>
                <Card className="divide-y divide-separator">
                  {report.openTrades.map((trade, index) => {
                    const ex = openTradeExcursions(trade);
                    return (
                      <div
                        key={`${trade.entryId}-${trade.entryBar}-${index}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center gap-1 font-medium text-text">
                            {trade.isLong ? (
                              <ArrowUpRight size={13} className="text-text-secondary" aria-hidden />
                            ) : (
                              <ArrowDownRight
                                size={13}
                                className="text-text-secondary"
                                aria-hidden
                              />
                            )}
                            {trade.isLong ? r.long : r.short}
                          </span>
                          <span className="tabular-nums text-text-secondary">
                            {r.entryQty(
                              formatReportPrice(trade.entryPrice),
                              formatReportPrice(trade.quantity),
                            )}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-caption tabular-nums text-text-secondary">
                          {trade.entryId !== '' ? <span>{trade.entryId}</span> : null}
                          {trade.entryTime > 0 ? <span>{timestamp(trade.entryTime)}</span> : null}
                          <span>{r.runUp(formatMoney(ex.runUp))}</span>
                          <span>{r.drawdown(formatMoney(ex.drawdown))}</span>
                        </div>
                      </div>
                    );
                  })}
                </Card>
              </div>
            ) : null}

            {/* Closed Trades */}
            <div className="flex flex-col gap-1.5">
              <h3 className="text-caption font-medium text-text-secondary">
                {closed.total === 0 ? r.tradesHeading : r.tradesHeadingCount(closed.total)}
              </h3>
              {closed.total === 0 ? (
                <Card className="p-3">
                  <div className="text-body font-medium text-text-secondary">
                    {r.noClosedTradesTitle}
                  </div>
                  <p className="mt-0.5 text-caption text-text-tertiary">
                    {r.noClosedTradesMessage}
                  </p>
                </Card>
              ) : (
                <>
                  <Card className="divide-y divide-separator">
                    {closed.shown.map((trade) => (
                      <div
                        key={trade.id}
                        title={tradeDetails(trade, m)}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-3">
                          <span className="text-caption tabular-nums text-text-tertiary">
                            #{trade.id}
                          </span>
                          <span className="inline-flex items-center gap-1 text-body text-text">
                            {trade.isLong ? (
                              <ArrowUpRight size={13} className="text-text-secondary" aria-hidden />
                            ) : (
                              <ArrowDownRight
                                size={13}
                                className="text-text-secondary"
                                aria-hidden
                              />
                            )}
                            {trade.isLong ? r.long : r.short}
                          </span>
                          <span className="tabular-nums text-text-secondary">
                            {formatReportPrice(trade.entryPrice)} {'\u2192'}{' '}
                            {formatReportPrice(trade.exitPrice)}
                          </span>
                          <span className="text-caption tabular-nums text-text-tertiary">
                            {heldBars(trade, m)}
                          </span>
                        </div>
                        <span className={cx('font-medium tabular-nums', moneyTone(trade.profit))}>
                          {formatSignedMoney(trade.profit)}
                        </span>
                      </div>
                    ))}
                  </Card>
                  {closed.truncated ? (
                    <p className="text-caption text-text-tertiary">
                      {r.showingLatest(TRADE_LIMIT, closed.total)}
                    </p>
                  ) : null}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
