// Ported from DegenView src/ui/paper/tables.rs (the positions, orders, fills and trades lists, the
// side and profit tints, the empty lines) (GPL-3.0-only).
// What an account holds and did, one list each: open positions (Close, Reverse), working orders
// (Edit, Cancel), fills and closed trades, newest first. Green and red say long or short, buy or
// sell, profit or loss, and nothing else.
import { zonedTimestamp } from '@md/core/format';
import { money, pnlTone, price, quantity, signedMoney } from '@md/core/paper/format';
import { parseDecimal, usesLimitPrice, usesStopPrice } from '@md/core/paper/ticket';
import { closedTradeNetPnl, positionSide, remainingQuantity } from '@md/core/paper/types';
import type {
  PaperAccountState,
  PaperClosedTrade,
  PaperCurrency,
  PaperFill,
  PaperOrder,
  PaperOrderChanges,
  PaperPosition,
} from '@md/protocol/paper';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useTimeZone } from '../settings/zone.ts';
import { failureMessage, PAPER_KEY } from './api.ts';

/** When a fill or a trade was, in the time zone the settings name. */
function when(epochMs: number, zone: string): string {
  return zonedTimestamp(epochMs, zone);
}

function toneClass(value: number): string {
  const tone = pnlTone(value);
  if (tone === 'profit') return 'text-up';
  if (tone === 'loss') return 'text-down';
  return 'text-text-secondary';
}

function Empty({ children }: { readonly children: ReactNode }) {
  return <p className="px-1 py-4 text-center text-caption text-text-secondary">{children}</p>;
}

function Row({ children, label }: { readonly children: ReactNode; readonly label: string }) {
  return (
    <li
      aria-label={label}
      className="flex flex-col gap-1 border-b border-separator py-2 last:border-b-0"
    >
      {children}
    </li>
  );
}

/** The book has moved: every paper query reads it again. */
function useRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: PAPER_KEY });
}

function PositionRow({
  position,
  state,
}: {
  readonly position: PaperPosition;
  readonly state: PaperAccountState;
}) {
  const m = useMessages();
  const t = m.paper.tables;
  const api = useApi();
  const refresh = useRefresh();
  const { instrument } = position;
  const side = positionSide(position);
  const close = useMutation({
    mutationFn: (reverse: boolean) =>
      api.call(API_ROUTES.paper.closePosition, {
        params: { id: state.account.id },
        body: { market: instrument.market, reverse },
      }),
    onSettled: refresh,
  });
  const size = quantity(Math.abs(position.signedQuantity), instrument);
  return (
    <Row label={t.positionRowAria(instrument.name)}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-semibold">{instrument.name}</span>
        <span
          className={cx('text-caption font-semibold', side === 'long' ? 'text-up' : 'text-down')}
        >
          {t.positionSideBadge[side]}
        </span>
      </div>
      <div className="flex items-center gap-2 text-caption tabular-nums">
        <span className="min-w-0 flex-1 truncate text-text-secondary">
          {`${size} @ ${price(position.averageEntryPrice, instrument)}`}
          {position.markPrice === undefined
            ? t.noPriceSuffix
            : ` · ${price(position.markPrice, instrument)}`}
        </span>
        {position.unrealizedPnl === undefined ? null : (
          <span className={toneClass(position.unrealizedPnl)}>
            {signedMoney(position.unrealizedPnl, state.account.currency)}
          </span>
        )}
      </div>
      <div className="flex gap-1">
        <Button
          tone="quiet"
          busy={close.isPending && close.variables === false}
          onClick={() => close.mutate(false)}
        >
          {m.common.close}
        </Button>
        <Button
          tone="quiet"
          busy={close.isPending && close.variables === true}
          onClick={() => close.mutate(true)}
        >
          {t.reverse}
        </Button>
      </div>
      {close.isError ? (
        <StatusMessage tone="error">{failureMessage(close.error, m)}</StatusMessage>
      ) : null}
    </Row>
  );
}

/** What can be changed on a working order: its size and the prices its type takes. */
function EditOrderDialog({
  order,
  accountId,
  open,
  onOpenChange,
}: {
  readonly order: PaperOrder;
  readonly accountId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const m = useMessages();
  const t = m.paper.tables;
  const api = useApi();
  const refresh = useRefresh();
  const { instrument } = order;
  const [quantityText, setQuantityText] = useState(String(order.quantity));
  const [limitText, setLimitText] = useState(
    order.limitPrice === undefined ? '' : String(order.limitPrice),
  );
  const [stopText, setStopText] = useState(
    order.stopPrice === undefined ? '' : String(order.stopPrice),
  );
  const size = parseDecimal(quantityText, false);
  const limit = parseDecimal(limitText, false);
  const stop = parseDecimal(stopText, false);
  const changes: PaperOrderChanges = {
    ...(size !== undefined && size !== order.quantity ? { quantity: size } : {}),
    ...(usesLimitPrice(order.type) && limit !== undefined && limit !== order.limitPrice
      ? { limitPrice: limit }
      : {}),
    ...(usesStopPrice(order.type) && stop !== undefined && stop !== order.stopPrice
      ? { stopPrice: stop }
      : {}),
  };
  const invalid =
    size === undefined ||
    size <= 0 ||
    (usesLimitPrice(order.type) && (limit === undefined || limit <= 0)) ||
    (usesStopPrice(order.type) && (stop === undefined || stop <= 0));
  const save = useMutation({
    mutationFn: () =>
      api.call(API_ROUTES.paper.modifyOrder, {
        params: { id: accountId, orderId: order.id },
        body: changes,
      }),
    onSuccess: () => onOpenChange(false),
    onSettled: refresh,
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!invalid && Object.keys(changes).length > 0 && !save.isPending) save.mutate();
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(380px,calc(100vw-24px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float">
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-body font-semibold">{t.editOrderTitle}</Dialog.Title>
            <Dialog.Description className="text-caption text-text-secondary">
              {t.editOrderDescription(
                t.orderSideBadge[order.side],
                instrument.name,
                quantity(order.filledQuantity, instrument),
              )}
            </Dialog.Description>
          </div>
          <form onSubmit={onSubmit} className="flex flex-col gap-3">
            <TextField
              label={m.paper.ticket.quantityLabel}
              inputMode="decimal"
              value={quantityText}
              error={size === undefined || size <= 0 ? t.quantityPositive : null}
              onChange={(event) => setQuantityText(event.target.value)}
            />
            {usesLimitPrice(order.type) ? (
              <TextField
                label={m.paper.ticket.limitPriceLabel}
                inputMode="decimal"
                value={limitText}
                error={limit === undefined || limit <= 0 ? t.pricePositive : null}
                onChange={(event) => setLimitText(event.target.value)}
              />
            ) : null}
            {usesStopPrice(order.type) ? (
              <TextField
                label={m.paper.ticket.stopPriceLabel}
                inputMode="decimal"
                value={stopText}
                error={stop === undefined || stop <= 0 ? t.pricePositive : null}
                onChange={(event) => setStopText(event.target.value)}
              />
            ) : null}
            {save.isError ? (
              <StatusMessage tone="error">{failureMessage(save.error, m)}</StatusMessage>
            ) : null}
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button>{m.common.cancel}</Button>
              </Dialog.Close>
              <Button
                submit
                tone="prominent"
                busy={save.isPending}
                disabled={invalid || Object.keys(changes).length === 0}
              >
                {m.common.save}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function OrderRow({
  order,
  accountId,
}: {
  readonly order: PaperOrder;
  readonly accountId: string;
}) {
  const m = useMessages();
  const t = m.paper.tables;
  const api = useApi();
  const refresh = useRefresh();
  const [editing, setEditing] = useState(false);
  const cancel = useMutation({
    mutationFn: () =>
      api.call(API_ROUTES.paper.cancelOrder, { params: { id: accountId, orderId: order.id } }),
    onSettled: refresh,
  });
  const { instrument } = order;
  const tag = order.role === 'entry' ? t.orderTypeBadge[order.type] : t.orderRoleBadge[order.role];
  const prices = [order.limitPrice, order.stopPrice]
    .filter((each) => each !== undefined)
    .map((each) => price(each, instrument))
    .join(' / ');
  const live = order.status === 'working' || order.status === 'partially_filled';
  return (
    <Row label={t.orderRowAria(instrument.name)}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-semibold">{instrument.name}</span>
        <span
          className={cx(
            'text-caption font-semibold',
            order.side === 'buy' ? 'text-up' : 'text-down',
          )}
        >
          {`${tag} ${t.orderSideBadge[order.side]}`}
        </span>
      </div>
      <div className="flex items-center gap-2 text-caption tabular-nums text-text-secondary">
        <span className="min-w-0 flex-1 truncate">
          {`${quantity(remainingQuantity(order), instrument)}${prices === '' ? '' : ` @ ${prices}`}`}
        </span>
        <span>{t.orderStatus[order.status]}</span>
      </div>
      {live ? (
        <div className="flex gap-1">
          {order.type === 'market' ? null : (
            <Button tone="quiet" onClick={() => setEditing(true)}>
              {m.common.edit}
            </Button>
          )}
          <Button tone="quiet" busy={cancel.isPending} onClick={() => cancel.mutate()}>
            {t.cancelOrder}
          </Button>
        </div>
      ) : null}
      {cancel.isError ? (
        <StatusMessage tone="error">{failureMessage(cancel.error, m)}</StatusMessage>
      ) : null}
      {editing ? (
        <EditOrderDialog
          order={order}
          accountId={accountId}
          open={editing}
          onOpenChange={setEditing}
        />
      ) : null}
    </Row>
  );
}

export function PositionsList({ state }: { readonly state: PaperAccountState }) {
  const m = useMessages();
  if (state.positions.length === 0) return <Empty>{m.paper.tables.noOpenPositions}</Empty>;
  return (
    <ul aria-label={m.paper.tables.positionsAria}>
      {state.positions.map((position) => (
        <PositionRow
          key={position.instrument.market.source + position.instrument.market.symbol}
          position={position}
          state={state}
        />
      ))}
    </ul>
  );
}

export function OrdersList({ state }: { readonly state: PaperAccountState }) {
  const m = useMessages();
  if (state.openOrders.length === 0) return <Empty>{m.paper.tables.noWorkingOrders}</Empty>;
  return (
    <ul aria-label={m.paper.tables.ordersAria}>
      {state.openOrders.map((order) => (
        <OrderRow key={order.id} order={order} accountId={state.account.id} />
      ))}
    </ul>
  );
}

export function FillsList({
  fills,
  currency,
}: {
  readonly fills: readonly PaperFill[];
  readonly currency: PaperCurrency;
}) {
  const m = useMessages();
  const t = m.paper.tables;
  const zone = useTimeZone();
  if (fills.length === 0) return <Empty>{t.noFillsYet}</Empty>;
  return (
    <ul aria-label={t.fillsAria}>
      {fills.map((fill) => (
        <Row key={fill.id} label={t.fillRowAria(fill.instrument.name)}>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-semibold">{fill.instrument.name}</span>
            <span
              className={cx(
                'text-caption font-semibold',
                fill.side === 'buy' ? 'text-up' : 'text-down',
              )}
            >
              {t.orderSideBadge[fill.side]}
            </span>
          </div>
          <div className="flex items-center gap-2 text-caption tabular-nums text-text-secondary">
            <span className="min-w-0 flex-1 truncate">
              {`${quantity(fill.quantity, fill.instrument)} @ ${price(fill.price, fill.instrument)}`}
              {fill.commission === 0 ? '' : t.feeSuffix(money(fill.commission, currency))}
            </span>
            <span>{when(fill.at, zone)}</span>
          </div>
        </Row>
      ))}
    </ul>
  );
}

export function TradesList({
  trades,
  currency,
}: {
  readonly trades: readonly PaperClosedTrade[];
  readonly currency: PaperCurrency;
}) {
  const m = useMessages();
  const t = m.paper.tables;
  const zone = useTimeZone();
  if (trades.length === 0) return <Empty>{t.noClosedTradesYet}</Empty>;
  return (
    <ul aria-label={t.tradesAria}>
      {trades.map((trade) => {
        const net = closedTradeNetPnl(trade);
        return (
          <Row key={trade.id} label={t.tradeRowAria(trade.instrument.name)}>
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-semibold">{trade.instrument.name}</span>
              <span className={toneClass(net)}>{signedMoney(net, currency)}</span>
            </div>
            <div className="flex items-center gap-2 text-caption tabular-nums text-text-secondary">
              <span className="min-w-0 flex-1 truncate">
                {`${trade.side === 'long' ? t.long : t.short} ${quantity(trade.quantity, trade.instrument)} · ${price(trade.entryPrice, trade.instrument)} → ${price(trade.exitPrice, trade.instrument)}`}
              </span>
              <span>{when(trade.exitAt, zone)}</span>
            </div>
          </Row>
        );
      })}
    </ul>
  );
}
