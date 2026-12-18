// Ported from DegenView src/ui/portfolio/transaction_editor.rs and src/model/portfolio/editor.rs
// (the fields, which a type needs, the summary) (GPL-3.0-only).
// The sheet that adds a transaction or edits one: the market it is priced from, its type, quantity,
// price and fee, when it happened and a note, and what it comes to. The server's ledger decides:
// a sale of more than was held is refused there and said here.
import { baseAsset, displaySymbol, quoteAsset } from '@md/core/market/instrument';
import { parseDecimal } from '@md/core/paper/ticket';
import { PortfolioValueFormatter } from '@md/core/portfolio/format';
import { currencyFromQuoteSymbol } from '@md/core/portfolio/types';
import { type EntityId, SOURCE_DISPLAY_NAMES, SOURCE_IDS, type SourceId } from '@md/protocol/base';
import {
  PortfolioCurrency as Currencies,
  type PortfolioAsset,
  type PortfolioCurrency,
  type PortfolioTransaction,
  type PortfolioTransactionCreate,
  PortfolioTransactionType,
} from '@md/protocol/portfolio';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { type FormEvent, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { CURRENCY_LABELS, failureMessage, PORTFOLIO_KEY } from './api.ts';
import { DateTimeField, epochOfLocal, localDateTime, SelectField } from './fields.tsx';

const SOURCES = SOURCE_IDS.filter((source) => source !== 'coin_market_cap').map((source) => ({
  value: source,
  label: SOURCE_DISPLAY_NAMES[source],
}));
const CURRENCIES = Currencies.options.map((currency) => ({
  value: currency,
  label: CURRENCY_LABELS[currency],
}));

/** The asset a market is: its pair label (`BTC/USDT`) and the currency its prices are in. */
function assetOf(source: SourceId, symbol: string, name: string): PortfolioAsset {
  const market = { source, symbol: symbol.trim() };
  const quote = quoteAsset(source, market.symbol);
  const label =
    quote === undefined
      ? displaySymbol(source, market.symbol)
      : `${baseAsset(source, market.symbol)}/${quote}`;
  return {
    market,
    symbol: label,
    name: name.trim() === '' ? label : name.trim(),
    quoteCurrency: currencyFromQuoteSymbol(quote),
  };
}

/** A number typed in a field, when it is one of zero or more. */
function amountOf(text: string): number | undefined {
  const value = parseDecimal(text, false);
  return value !== undefined && value >= 0 ? value : undefined;
}

export interface TransactionEditorProps {
  readonly portfolioId: EntityId;
  readonly baseCurrency: PortfolioCurrency;
  /** The transaction to edit; a new one without it. */
  readonly transaction?: PortfolioTransaction | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The wall clock, for a new transaction's time. */
  readonly now: () => number;
}

/** Adds or edits a transaction. */
export function TransactionEditor({
  portfolioId,
  baseCurrency,
  transaction,
  open,
  onOpenChange,
  now,
}: TransactionEditorProps) {
  const m = useMessages();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[92dvh] w-[min(520px,calc(100vw-24px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float">
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-body font-semibold">
              {transaction === undefined
                ? m.portfolio.editor.addTitle
                : m.portfolio.editor.editTitle}
            </Dialog.Title>
            <Dialog.Description className="text-caption text-text-secondary">
              {transaction === undefined
                ? m.portfolio.editor.addDescription
                : m.portfolio.editor.editDescription}
            </Dialog.Description>
          </div>
          <EditorForm
            portfolioId={portfolioId}
            baseCurrency={baseCurrency}
            transaction={transaction}
            now={now}
            onDone={() => onOpenChange(false)}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function EditorForm({
  portfolioId,
  baseCurrency,
  transaction,
  now,
  onDone,
}: {
  readonly portfolioId: EntityId;
  readonly baseCurrency: PortfolioCurrency;
  readonly transaction: PortfolioTransaction | undefined;
  readonly now: () => number;
  readonly onDone: () => void;
}) {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const [source, setSource] = useState<SourceId>(transaction?.asset.market.source ?? 'binance');
  const [symbol, setSymbol] = useState(transaction?.asset.market.symbol ?? '');
  const [name, setName] = useState(transaction?.asset.name ?? '');
  const [type, setType] = useState(transaction?.type ?? 'buy');
  const [quantityText, setQuantityText] = useState(
    transaction === undefined ? '' : String(transaction.quantity),
  );
  const [priceText, setPriceText] = useState(
    transaction?.price === undefined ? '' : String(transaction.price),
  );
  const [currency, setCurrency] = useState<PortfolioCurrency>(
    transaction?.priceCurrency ?? baseCurrency,
  );
  const [feeText, setFeeText] = useState(transaction === undefined ? '0' : String(transaction.fee));
  const [when, setWhen] = useState(localDateTime(transaction?.time ?? now()));
  const [notes, setNotes] = useState(transaction?.notes ?? '');

  const types = PortfolioTransactionType.options.map((value) => ({
    value,
    label: m.portfolio.transactionTypes[value],
  }));
  const quantity = amountOf(quantityText);
  const price = priceText.trim() === '' ? undefined : amountOf(priceText);
  const fee = feeText.trim() === '' ? 0 : amountOf(feeText);
  const time = epochOfLocal(when);
  const needsPrice = type === 'buy' || type === 'sell';
  const issues = {
    symbol: symbol.trim() === '' ? m.portfolio.editor.validation.enterSymbol : null,
    quantity:
      quantityText.trim() !== '' && (quantity === undefined || quantity <= 0)
        ? m.portfolio.editor.validation.enterQuantity
        : null,
    price:
      priceText.trim() !== '' && price === undefined
        ? m.portfolio.editor.validation.enterPrice
        : needsPrice && priceText.trim() === ''
          ? m.portfolio.editor.validation.typeNeedsPrice(m.portfolio.transactionTypes[type])
          : null,
    fee: fee === undefined ? m.portfolio.editor.validation.enterFee : null,
    time: time === undefined ? m.portfolio.editor.validation.enterDateTime : null,
  };
  const complete =
    Object.values(issues).every((issue) => issue === null) &&
    quantity !== undefined &&
    quantity > 0;

  const save = useMutation({
    mutationFn: async () => {
      if (quantity === undefined || fee === undefined || time === undefined) {
        throw new Error('The transaction is not complete.');
      }
      const fields: PortfolioTransactionCreate = {
        asset: assetOf(source, symbol, name),
        type,
        quantity,
        ...(price === undefined ? {} : { price }),
        priceCurrency: currency,
        fee,
        feeCurrency: currency,
        time,
        ...(notes.trim() === '' ? {} : { notes: notes.trim() }),
        source: transaction?.source ?? 'manual',
        ...(transaction?.externalId === undefined ? {} : { externalId: transaction.externalId }),
      };
      if (transaction === undefined) {
        await api.call(API_ROUTES.portfolio.addTransaction, {
          params: { id: portfolioId },
          body: fields,
        });
      } else {
        await api.call(API_ROUTES.portfolio.updateTransaction, {
          params: { id: portfolioId, transactionId: transaction.id },
          body: { ...fields, revision: transaction.revision },
        });
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY });
      onDone();
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (complete && !save.isPending) save.mutate();
  };
  const format = new PortfolioValueFormatter(currency, false);
  const total =
    quantity === undefined || price === undefined ? undefined : quantity * price + (fee ?? 0);

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SelectField
          label={m.portfolio.editor.exchangeLabel}
          value={source}
          options={SOURCES}
          onChange={setSource}
        />
        <TextField
          label={m.portfolio.editor.symbolLabel}
          placeholder={m.portfolio.editor.symbolPlaceholder}
          autoCapitalize="characters"
          value={symbol}
          error={symbol === '' ? null : issues.symbol}
          onChange={(event) => setSymbol(event.target.value)}
        />
      </div>
      <TextField
        label={m.portfolio.editor.nameLabel}
        placeholder={m.portfolio.editor.optionalPlaceholder}
        maxLength={500}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <SelectField
        label={m.portfolio.editor.typeLabel}
        value={type}
        options={types}
        onChange={setType}
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextField
          label={m.portfolio.editor.quantityLabel}
          inputMode="decimal"
          autoComplete="off"
          value={quantityText}
          error={issues.quantity}
          onChange={(event) => setQuantityText(event.target.value)}
        />
        <TextField
          label={m.portfolio.editor.priceLabel}
          inputMode="decimal"
          autoComplete="off"
          placeholder={needsPrice ? undefined : m.portfolio.editor.optionalPlaceholder}
          value={priceText}
          error={issues.price}
          onChange={(event) => setPriceText(event.target.value)}
        />
        <SelectField
          label={m.portfolio.editor.currencyLabel}
          value={currency}
          options={CURRENCIES}
          onChange={setCurrency}
        />
        <TextField
          label={m.portfolio.editor.feeLabel}
          inputMode="decimal"
          autoComplete="off"
          value={feeText}
          error={issues.fee}
          onChange={(event) => setFeeText(event.target.value)}
        />
      </div>
      <DateTimeField
        label={m.portfolio.editor.dateTimeLabel}
        value={when}
        error={issues.time}
        onChange={setWhen}
      />
      <TextField
        label={m.portfolio.editor.notesLabel}
        placeholder={m.portfolio.editor.optionalPlaceholder}
        maxLength={2_000}
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
      />
      <p className="text-caption text-text-secondary">
        {total === undefined
          ? m.portfolio.editor.totalEmpty
          : m.portfolio.editor.totalValue(format.money(total))}
      </p>
      {save.isError ? (
        <StatusMessage tone="error">{failureMessage(save.error, m)}</StatusMessage>
      ) : null}
      <div className="flex justify-end gap-2">
        <Dialog.Close asChild>
          <Button>{m.common.cancel}</Button>
        </Dialog.Close>
        <Button submit tone="prominent" busy={save.isPending} disabled={!complete}>
          {transaction === undefined ? m.portfolio.editor.addTitle : m.common.save}
        </Button>
      </div>
    </form>
  );
}
