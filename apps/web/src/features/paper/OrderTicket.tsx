// Ported from DegenView src/ui/paper/form.rs (the fields, their captions and the line under each)
// and src/model/paper/ticket.rs through `@md/core/paper/ticket` (the rules) (GPL-3.0-only).
// The order ticket for the charted market: side, type, quantity (or a share of the funds), the
// prices the type takes, an optional take profit and stop loss, time in force, and what the order
// costs, then Buy or Sell. The ticket only warns: the server's engine decides.
import { displaySymbol, sameMarket } from '@md/core/market/instrument';
import { price as formatPrice, quantity as formatQuantity, money } from '@md/core/paper/format';
import {
  decimalText,
  isAligned,
  openTicketDraft,
  quantityForFundsFraction,
  roundedToIncrement,
  type TicketDraft,
  type TicketField,
  type TicketIssues,
  ticketEstimatedFee,
  ticketLimitPrice,
  ticketMarketPrice,
  ticketNotional,
  ticketQuantity,
  ticketRequiredMargin,
  ticketShortfall,
  ticketStopLoss,
  ticketStopPrice,
  ticketTakeProfit,
  ticketValuationPrice,
  toProtocolRequest,
  usesLimitPrice,
  usesStopPrice,
} from '@md/core/paper/ticket';
import { createChartInstrument, leverageForAssetClass } from '@md/core/paper/types';
import type { MarketRef } from '@md/protocol/base';
import type {
  PaperAccountState,
  PaperOrder,
  PaperOrderType,
  PaperTimeInForce,
} from '@md/protocol/paper';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { type Messages, useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useLiveSocket } from '../../ws/LiveSocketProvider.tsx';
import { failureMessage, PAPER_KEY } from './api.ts';

const ORDER_TYPES: readonly PaperOrderType[] = ['market', 'limit', 'stop', 'stop_limit'];
const TIME_IN_FORCES: readonly PaperTimeInForce[] = ['good_til_canceled', 'day'];
const SHARES = [0.25, 0.5, 1] as const;

function priceValidation(
  draft: TicketDraft,
  text: string,
  value: number | undefined,
  v: Messages['paper']['ticket']['validation'],
): string | undefined {
  if (text.trim().length === 0) return undefined;
  if (value === undefined) return v.enterNumber;
  if (value <= 0) return v.greaterThanZero;
  if (!isAligned(value, draft.instrument.tickSize)) {
    return v.multipleOf(formatPrice(draft.instrument.tickSize, draft.instrument));
  }
  return undefined;
}

function protectionValidation(
  draft: TicketDraft,
  text: string,
  value: number | undefined,
  isTakeProfit: boolean,
  v: Messages['paper']['ticket']['validation'],
): string | undefined {
  const base = priceValidation(draft, text, value, v);
  if (base !== undefined) return base;
  const entry = ticketValuationPrice(draft);
  if (value === undefined || entry === undefined) return undefined;
  const above = (draft.side === 'buy') === isTakeProfit;
  const shown = formatPrice(entry, draft.instrument);
  if (above && value <= entry) return v.aboveEntry(shown);
  if (!above && value >= entry) return v.belowEntry(shown);
  return undefined;
}

function localizedTicketIssues(draft: TicketDraft, m: Messages): TicketIssues {
  const v = m.paper.ticket.validation;
  const result: { [K in TicketField]?: string } = {};
  if (draft.quantityText.trim().length > 0) {
    const { instrument } = draft;
    const qty = ticketQuantity(draft);
    let issue: string | undefined;
    if (qty === undefined) issue = v.enterNumber;
    else if (qty <= 0) issue = v.greaterThanZero;
    else if (qty < instrument.minimumQuantity) {
      issue = v.minimum(formatQuantity(instrument.minimumQuantity, instrument));
    } else if (!isAligned(qty, instrument.quantityIncrement)) {
      issue = v.multipleOf(formatQuantity(instrument.quantityIncrement, instrument));
    }
    if (issue !== undefined) result.quantity = issue;
  }
  if (usesLimitPrice(draft.type)) {
    const issue = priceValidation(draft, draft.limitPriceText, ticketLimitPrice(draft), v);
    if (issue !== undefined) result.limitPrice = issue;
  }
  if (usesStopPrice(draft.type)) {
    const issue = priceValidation(draft, draft.stopPriceText, ticketStopPrice(draft), v);
    if (issue !== undefined) result.stopPrice = issue;
  }
  const tp = protectionValidation(draft, draft.takeProfitText, ticketTakeProfit(draft), true, v);
  if (tp !== undefined) result.takeProfit = tp;
  const sl = protectionValidation(draft, draft.stopLossText, ticketStopLoss(draft), false, v);
  if (sl !== undefined) result.stopLoss = sl;
  return result;
}

/** The last price of `market` on the live socket, while the ticket shows it. */
function useLastPrice(market: MarketRef): number | undefined {
  const socket = useLiveSocket();
  const [held, setHeld] = useState<{ readonly market: MarketRef; readonly last: number } | null>(
    null,
  );
  const { source, symbol } = market;
  useEffect(() => {
    const wanted: MarketRef = { source, symbol };
    const subscription = socket.subscribeQuotes([wanted], {
      quotes: (quotes) => {
        const mine = quotes.find((quote) => sameMarket(quote.market, wanted));
        if (mine?.last !== undefined) setHeld({ market: wanted, last: mine.last });
      },
      error: () => setHeld(null),
    });
    return () => subscription.close();
  }, [socket, source, symbol]);
  return held !== null && sameMarket(held.market, market) ? held.last : undefined;
}

/** What a placed order did, in a line under the button. */
function placedText(order: PaperOrder, m: Messages): string {
  const { instrument } = order;
  const size = formatQuantity(order.filledQuantity || order.quantity, instrument);
  if (order.status === 'filled' && order.averageFillPrice !== undefined) {
    return m.paper.ticket.filledOrder(size, formatPrice(order.averageFillPrice, instrument));
  }
  return m.paper.ticket.placedOrder(size, instrument.symbol);
}

export interface OrderTicketProps {
  readonly market: MarketRef;
  readonly state: PaperAccountState;
}

/** The order ticket of `state`'s account, for `market`. */
export function OrderTicket({ market, state }: OrderTicketProps) {
  const m = useMessages();
  const t = m.paper.ticket;
  const api = useApi();
  const queryClient = useQueryClient();
  const last = useLastPrice(market);
  const instrument = createChartInstrument(
    market.symbol,
    displaySymbol(market.source, market.symbol),
    market.source,
  );
  const [typed, setTyped] = useState<TicketDraft>(() =>
    openTicketDraft(instrument, undefined, 'buy'),
  );
  const [priced, setPriced] = useState(false);
  const [outcome, setOutcome] = useState<{ readonly ok: boolean; readonly text: string } | null>(
    null,
  );
  const { account, metrics } = state;

  // A new market starts a new ticket.
  const { source, symbol } = market;
  useEffect(() => {
    const fresh = createChartInstrument(symbol, displaySymbol(source, symbol), source);
    setTyped(openTicketDraft(fresh, undefined, 'buy'));
    setPriced(false);
    setOutcome(null);
  }, [source, symbol]);

  // Its first price goes into the price fields left empty, so a limit or a stop starts at the
  // market (`TicketDraft::opening`).
  const tick = instrument.tickSize;
  useEffect(() => {
    if (last === undefined || priced) return;
    setPriced(true);
    const text = decimalText(roundedToIncrement(last, tick), false);
    setTyped((current) =>
      current.limitPriceText === '' && current.stopPriceText === ''
        ? { ...current, limitPriceText: text, stopPriceText: text }
        : current,
    );
  }, [last, priced, tick]);

  const position = state.positions.find((each) => sameMarket(each.instrument.market, market));
  const draft: TicketDraft = {
    ...typed,
    instrument,
    last,
    availableFunds: metrics.availableFunds,
    leverage: Math.max(1, leverageForAssetClass(account.settings.leverage, instrument.assetClass)),
    commission: account.settings.commission,
    existingSignedQuantity: position?.signedQuantity ?? 0,
  };
  const issues = localizedTicketIssues(draft, m);
  const request = toProtocolRequest(draft);
  const missingPrice =
    (usesLimitPrice(draft.type) && draft.limitPriceText.trim() === '') ||
    (usesStopPrice(draft.type) && draft.stopPriceText.trim() === '');
  const shortfall = ticketShortfall(draft);
  const ready =
    request !== undefined &&
    Object.keys(issues).length === 0 &&
    !missingPrice &&
    shortfall === undefined &&
    (ticketQuantity(draft) ?? 0) > 0;

  const place = useMutation({
    mutationFn: () => {
      if (request === undefined) throw new Error('No order to place.');
      return api.call(API_ROUTES.paper.placeOrder, { params: { id: account.id }, body: request });
    },
    onSuccess: (order) => {
      setOutcome({ ok: true, text: placedText(order, m) });
      setTyped((current) => ({ ...current, takeProfitText: '', stopLossText: '' }));
    },
    onError: (error) => setOutcome({ ok: false, text: failureMessage(error, m) }),
    // A refused order is kept in the history too: either way the book has moved.
    onSettled: () => queryClient.invalidateQueries({ queryKey: PAPER_KEY }),
  });

  const edit = (change: Partial<TicketDraft>) => {
    setTyped((current) => ({ ...current, ...change }));
    setOutcome(null);
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (ready && !place.isPending) place.mutate();
  };

  const currency = account.currency;
  const marketPrice = ticketMarketPrice(draft);
  const notional = ticketNotional(draft);
  const margin = ticketRequiredMargin(draft);
  const fee = ticketEstimatedFee(draft);
  const sideLabel = t.sides[draft.side];
  const quantityText = ticketQuantity(draft);
  const typeOptions = ORDER_TYPES.map((value) => ({ value, label: t.orderTypes[value] }));
  const durationOptions = TIME_IN_FORCES.map((value) => ({ value, label: t.durations[value] }));

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3" aria-label={t.formAria}>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label={t.sideLabel}
          value={draft.side}
          options={[
            { value: 'buy', label: t.sides.buy },
            { value: 'sell', label: t.sides.sell },
          ]}
          onChange={(side) => edit({ side })}
        />
        <span className="ms-auto text-caption text-text-secondary">
          {marketPrice === undefined
            ? t.noPriceYet
            : `${instrument.name} ${formatPrice(marketPrice, instrument)}`}
        </span>
      </div>
      <Segmented
        label={t.orderTypeLabel}
        value={draft.type}
        options={typeOptions}
        onChange={(type) => edit({ type })}
      />
      <TextField
        label={t.quantityLabel}
        inputMode="decimal"
        autoComplete="off"
        value={draft.quantityText}
        error={issues.quantity ?? null}
        onChange={(event) => edit({ quantityText: event.target.value })}
      />
      <fieldset className="flex gap-1" aria-label={t.fundsShareAria}>
        {SHARES.map((share) => {
          const size = quantityForFundsFraction(draft, share);
          return (
            <Button
              key={share}
              tone="quiet"
              disabled={size === undefined}
              onClick={() => {
                if (size !== undefined) edit({ quantityText: decimalText(size, false) });
              }}
            >
              {share * 100}%
            </Button>
          );
        })}
      </fieldset>
      {usesLimitPrice(draft.type) ? (
        <TextField
          label={t.limitPriceLabel}
          inputMode="decimal"
          autoComplete="off"
          value={draft.limitPriceText}
          error={issues.limitPrice ?? null}
          onChange={(event) => edit({ limitPriceText: event.target.value })}
        />
      ) : null}
      {usesStopPrice(draft.type) ? (
        <TextField
          label={t.stopPriceLabel}
          inputMode="decimal"
          autoComplete="off"
          value={draft.stopPriceText}
          error={issues.stopPrice ?? null}
          onChange={(event) => edit({ stopPriceText: event.target.value })}
        />
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <TextField
          label={t.takeProfitLabel}
          inputMode="decimal"
          autoComplete="off"
          placeholder={t.optionalPlaceholder}
          value={draft.takeProfitText}
          error={issues.takeProfit ?? null}
          onChange={(event) => edit({ takeProfitText: event.target.value })}
        />
        <TextField
          label={t.stopLossLabel}
          inputMode="decimal"
          autoComplete="off"
          placeholder={t.optionalPlaceholder}
          value={draft.stopLossText}
          error={issues.stopLoss ?? null}
          onChange={(event) => edit({ stopLossText: event.target.value })}
        />
      </div>
      {draft.type === 'market' ? null : (
        <Segmented
          label={t.timeInForceLabel}
          value={draft.timeInForce}
          options={durationOptions}
          onChange={(timeInForce) => edit({ timeInForce })}
        />
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption">
        <dt className="text-text-secondary">{t.orderValue}</dt>
        <dd className="text-end tabular-nums">
          {notional === undefined ? '—' : money(notional, currency)}
        </dd>
        <dt className="text-text-secondary">{t.margin}</dt>
        <dd className="text-end tabular-nums">
          {margin === undefined ? '—' : money(margin, currency)}
        </dd>
        {fee === undefined ? null : (
          <>
            <dt className="text-text-secondary">{t.estimatedFee}</dt>
            <dd className="text-end tabular-nums">{money(fee, currency)}</dd>
          </>
        )}
        <dt className="text-text-secondary">{t.available}</dt>
        <dd className="text-end tabular-nums">{money(metrics.availableFunds, currency)}</dd>
      </dl>
      {shortfall === undefined ? null : (
        <StatusMessage tone="error">{t.shortfall(money(shortfall, currency))}</StatusMessage>
      )}
      <Button tone="prominent" size="large" submit busy={place.isPending} disabled={!ready}>
        {quantityText === undefined || quantityText <= 0
          ? sideLabel
          : `${sideLabel} ${formatQuantity(quantityText, instrument)} ${instrument.name}`}
      </Button>
      {outcome === null ? null : (
        <StatusMessage tone={outcome.ok ? 'success' : 'error'}>{outcome.text}</StatusMessage>
      )}
    </form>
  );
}
