// Price alert create/edit dialog backed by `@md/core/alert/draft` (`PriceAlertDraft`).
import {
  ALERT_CURRENCIES,
  currencyCode,
  currencyGlyph,
  formatAlertPrice,
  plainAlertPrice,
} from '@md/core/alert';
import {
  DIRECTIONS,
  type Direction,
  isPercentDirection,
  PriceAlertDraft,
} from '@md/core/alert/draft';
import { parseDecimalText, plainNumber } from '@md/core/format';
import {
  type AlertCurrency,
  DEFAULT_PRICE_ALERT_MESSAGE,
  type PriceAlert,
  type PriceAlertFrequency,
} from '@md/protocol/alert';
import {
  type EntityId,
  type MarketRef,
  SOURCE_DISPLAY_NAMES,
  SOURCE_IDS,
  type SourceId,
} from '@md/protocol/base';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { type FormEvent, useEffect, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { describeError, type Messages, useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { PRICE_ALERTS_KEY, webhooksQuery } from './api.ts';

export interface PriceAlertDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly alert?: PriceAlert;
  readonly initialMarket?: MarketRef;
  readonly initialPrice?: number;
}

const DEFAULT_MARKET: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };

function shortSymbolOf(symbol: string): string {
  const clean = symbol.trim().toUpperCase();
  if (clean.includes('/')) return clean.split('/')[0] || clean;
  if (clean.includes('-')) return clean.split('-')[0] || clean;
  if (clean.includes('_')) return clean.split('_')[0] || clean;
  return clean.replace(/(USDT|USDC|USD)$/, '') || clean;
}

const SELECT_CLASS =
  'h-8 rounded-md border border-card-border bg-surface px-2.5 text-text outline-none focus:border-selected-stroke coarse:h-11';

function localizedDraftSummary(draft: PriceAlertDraft, m: Messages): string | undefined {
  const cond = draft.condition();
  if (cond === undefined) return undefined;
  const ticker = draft.marketInfoRef().symbol;
  const fmt = (value: number): string => formatAlertPrice(draft.currency(), value);
  let what: string;
  switch (cond.kind) {
    case 'crossing_up':
      what = m.alerts.summary.crossingUp(ticker, fmt(cond.level));
      break;
    case 'crossing_down':
      what = m.alerts.summary.crossingDown(ticker, fmt(cond.level));
      break;
    case 'crossing':
      what = m.alerts.summary.crossing(ticker, fmt(cond.level));
      break;
    case 'rises_by':
      what = m.alerts.summary.risesBy(ticker, plainNumber(cond.percent), fmt(cond.level));
      break;
    case 'falls_by':
      what = m.alerts.summary.fallsBy(ticker, plainNumber(cond.percent), fmt(cond.level));
      break;
  }
  const freq =
    draft.frequency === 'once' ? m.alerts.frequency.onceLower : m.alerts.frequency.everyTimeLower;
  return `${what} · ${freq}`;
}

class LocalValidationError extends Error {}

/** Modal form for creating or editing a price alert. */
export function PriceAlertDialog({
  open,
  onOpenChange,
  alert,
  initialMarket,
  initialPrice,
}: PriceAlertDialogProps) {
  const m = useMessages();
  const d = m.alerts.priceDialog;
  const api = useApi();
  const queryClient = useQueryClient();
  const webhooks = useQuery(webhooksQuery(api));

  const seedMarket = alert?.market ?? initialMarket ?? DEFAULT_MARKET;
  const [source, setSource] = useState<SourceId>(seedMarket.source);
  const [symbol, setSymbol] = useState(seedMarket.symbol);
  const [direction, setDirection] = useState<Direction>('above');
  const [target, setTarget] = useState('');
  const [percent, setPercent] = useState('');
  const [reference, setReference] = useState('');
  const [currency, setCurrency] = useState<AlertCurrency>('usd');
  const [frequency, setFrequency] = useState<PriceAlertFrequency>('once');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [push, setPush] = useState(true);
  const [webhookIds, setWebhookIds] = useState<EntityId[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const market = alert?.market ?? initialMarket ?? DEFAULT_MARKET;
    setSource(market.source);
    setSymbol(market.symbol);
    setFormError(null);
    if (alert !== undefined) {
      const draft = new PriceAlertDraft(
        { market: alert.market, symbol: alert.symbol, ...(alert.name ? { name: alert.name } : {}) },
        alert,
      );
      setDirection(draft.direction);
      setTarget(draft.target);
      setPercent(draft.percent);
      const existingRef = draft.reference();
      setReference(existingRef === undefined ? '' : plainAlertPrice(alert.currency, existingRef));
      setCurrency(draft.currency());
      setFrequency(draft.frequency);
      setNote(draft.note);
      setMessage(draft.webhookMessage);
      setPush(draft.push);
      setWebhookIds([...draft.webhookIds]);
    } else {
      setDirection('above');
      setTarget(initialPrice !== undefined ? plainAlertPrice('usd', initialPrice) : '');
      setPercent('');
      setReference(initialPrice !== undefined ? plainAlertPrice('usd', initialPrice) : '');
      setCurrency('usd');
      setFrequency('once');
      setNote('');
      setMessage('');
      setPush(true);
      setWebhookIds([]);
    }
  }, [open, alert, initialMarket, initialPrice]);

  const buildDraft = (): PriceAlertDraft => {
    const trimmedSymbol = symbol.trim();
    const draft = new PriceAlertDraft(
      {
        market: { source, symbol: trimmedSymbol || DEFAULT_MARKET.symbol },
        symbol: shortSymbolOf(trimmedSymbol || DEFAULT_MARKET.symbol),
      },
      alert,
      currency,
    );
    draft.setCurrency(currency);
    draft.direction = direction;
    draft.target = target;
    draft.percent = percent;
    const parsedRef = parseDecimalText(reference);
    if (parsedRef !== undefined && parsedRef > 0) {
      draft.setCurrentPrice(parsedRef);
    }
    draft.frequency = frequency;
    draft.note = note;
    draft.webhookMessage = message;
    draft.push = push;
    draft.sendsToWebhooks = webhookIds.length > 0;
    draft.webhookIds = [...webhookIds];
    return draft;
  };

  const draft = buildDraft();
  const summary = localizedDraftSummary(draft, m);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const trimmedSymbol = symbol.trim();
      if (trimmedSymbol.length === 0) {
        throw new LocalValidationError(m.alerts.validation.enterSymbol);
      }
      const checked = draft.validate();
      if (!checked.ok) {
        const first = checked.issues[0];
        throw new LocalValidationError(
          first === undefined ? m.alerts.validation.checkFields : m.alerts.validation[first.kind],
        );
      }
      if (alert === undefined) {
        return api.call(API_ROUTES.alert.createPrice, { body: checked.value });
      }
      return api.call(API_ROUTES.alert.updatePrice, {
        params: { id: alert.id },
        body: { revision: alert.revision, ...checked.value },
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PRICE_ALERTS_KEY });
      onOpenChange(false);
    },
    onError: (error) => {
      setFormError(error instanceof LocalValidationError ? error.message : describeError(error, m));
    },
  });

  const toggleWebhook = (id: EntityId) => {
    setWebhookIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    saveMutation.mutate();
  };

  const endpointList = webhooks.data?.endpoints ?? [];

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(480px,calc(100vw-24px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float">
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-body font-semibold">
              {alert === undefined ? d.newTitle : d.editTitle}
            </Dialog.Title>
            <Dialog.Description className="text-caption text-text-secondary">
              {m.alerts.directions[direction].blurb}
            </Dialog.Description>
          </div>

          <form onSubmit={onSubmit} className="flex flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="price-alert-source" className="text-body text-text-secondary">
                  {d.exchangeLabel}
                </label>
                <select
                  id="price-alert-source"
                  value={source}
                  onChange={(event) => setSource(event.target.value as SourceId)}
                  className={SELECT_CLASS}
                >
                  {SOURCE_IDS.map((each) => (
                    <option key={each} value={each}>
                      {SOURCE_DISPLAY_NAMES[each]}
                    </option>
                  ))}
                </select>
              </div>
              <TextField
                label={d.symbolLabel}
                value={symbol}
                onChange={(event) => setSymbol(event.target.value)}
                placeholder={d.symbolPlaceholder}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-body text-text-secondary">{d.conditionLabel}</span>
              <Segmented
                label={d.conditionLabel}
                value={direction}
                onChange={setDirection}
                options={DIRECTIONS.map((each) => ({
                  value: each,
                  label: m.alerts.directions[each].title,
                }))}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {isPercentDirection(direction) ? (
                <>
                  <TextField
                    label={d.percentLabel}
                    value={percent}
                    onChange={(event) => setPercent(event.target.value)}
                    placeholder={d.percentPlaceholder}
                    inputMode="decimal"
                  />
                  <TextField
                    label={d.referenceLabel(currencyGlyph(currency))}
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                    placeholder={d.pricePlaceholder}
                    inputMode="decimal"
                  />
                </>
              ) : (
                <TextField
                  label={d.targetLabel(currencyGlyph(currency))}
                  value={target}
                  onChange={(event) => setTarget(event.target.value)}
                  placeholder={d.pricePlaceholder}
                  inputMode="decimal"
                />
              )}

              <div className="flex flex-col gap-1.5">
                <label htmlFor="price-alert-currency" className="text-body text-text-secondary">
                  {d.currencyLabel}
                </label>
                <select
                  id="price-alert-currency"
                  value={currency}
                  onChange={(event) => setCurrency(event.target.value as AlertCurrency)}
                  className={SELECT_CLASS}
                >
                  {ALERT_CURRENCIES.map((each) => (
                    <option key={each} value={each}>
                      {currencyCode(each)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-body text-text-secondary">{d.frequencyLabel}</span>
              <Segmented
                label={d.frequencyLabel}
                value={frequency}
                onChange={setFrequency}
                options={[
                  { value: 'once', label: m.alerts.frequency.once },
                  { value: 'every_time', label: m.alerts.frequency.everyTime },
                ]}
              />
            </div>

            <TextField
              label={d.noteLabel}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={d.notePlaceholder}
            />

            <TextField
              label={d.messageLabel}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={DEFAULT_PRICE_ALERT_MESSAGE}
              hint={d.messageHint}
            />

            <div className="flex flex-col gap-2 rounded-card border border-card-border bg-card p-3">
              <Switch label={d.pushLabel} checked={push} onChange={setPush} />
              {endpointList.length > 0 ? (
                <div className="flex flex-col gap-1.5 pt-1">
                  <span className="text-caption text-text-secondary">{d.webhooksHeading}</span>
                  {endpointList.map((endpoint) => (
                    <label
                      key={endpoint.id}
                      className="flex min-h-7 items-center gap-2 text-body coarse:min-h-11"
                    >
                      <input
                        type="checkbox"
                        checked={webhookIds.includes(endpoint.id)}
                        onChange={() => toggleWebhook(endpoint.id)}
                      />
                      <span className="truncate">{endpoint.name}</span>
                      {endpoint.enabled ? null : (
                        <span className="text-caption text-text-tertiary">{d.disabledSuffix}</span>
                      )}
                    </label>
                  ))}
                </div>
              ) : null}
            </div>

            {summary === undefined ? null : (
              <p className="text-caption text-text-secondary">{summary}</p>
            )}
            {formError === null ? null : <StatusMessage tone="error">{formError}</StatusMessage>}

            <div className="flex justify-end gap-2 pt-1">
              <Dialog.Close asChild>
                <Button>{m.common.cancel}</Button>
              </Dialog.Close>
              <Button tone="prominent" submit busy={saveMutation.isPending}>
                {alert === undefined ? d.createAction : d.saveAction}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
