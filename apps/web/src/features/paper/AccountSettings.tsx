// Ported from DegenView src/model/paper/mod.rs (`PaperAccountSettings`: commission, leverage per
// asset class, slippage, what shows on the chart) (GPL-3.0-only).
// The account's settings sheet: the fields of its `PaperAccountSettings` the app follows, saved as
// they change (a typed number after a pause, or at once when its field is left), with no Save
// button. Executions on the chart and instant order placement have no control until the chart
// draws fills and has buy and sell buttons; a write keeps what the account holds for them. A number
// that cannot be used says why under its field and is not written. The line at the bottom says how
// the latest change went, and when the account changed elsewhere, that it was read again.
import { currencyCode } from '@md/core/paper/format';
import { decimalText, parseDecimal } from '@md/core/paper/ticket';
import type {
  PaperAccount,
  PaperAccountSettings,
  PaperCommission,
  PaperLeverage,
} from '@md/protocol/paper';
import { API_ROUTES } from '@md/protocol/rest';
import { useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isApiFailure } from '../../api/client.ts';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';
import type { Timer } from '../../ws/socket.ts';
import { failureMessage, PAPER_KEY } from './api.ts';
import { type PaperSettingsStatus, PaperSettingsWriter } from './settings.ts';

type CommissionKind = PaperCommission['kind'];

const COMMISSION_KINDS: readonly CommissionKind[] = [
  'none',
  'fixed_per_order',
  'percentage',
  'per_contract',
];

const LEVERAGE_KEYS: readonly (keyof PaperLeverage)[] = [
  'stocks',
  'crypto',
  'forex',
  'futures',
  'prediction',
];

/** A number as typed, when it is one in `[min, max]`; else why not. */
type NumberReading =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly error: string };

function readNumber(
  text: string,
  min: number,
  max: number,
  range: string,
  enterNumber: string,
): NumberReading {
  const value = parseDecimal(text, false);
  if (value === undefined) return { ok: false, error: enterNumber };
  if (value < min || value > max) return { ok: false, error: range };
  return { ok: true, value };
}

/** A typed number: written after the pause when it can be used, at once when the field is left. */
function NumberField({
  label,
  hint,
  value,
  read,
  onValue,
  onLeave,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly value: number;
  readonly read: (text: string) => NumberReading;
  readonly onValue: (value: number) => void;
  readonly onLeave: () => void;
}) {
  const [text, setText] = useState(() => decimalText(value, false));
  const reading = read(text);
  return (
    <TextField
      label={label}
      inputMode="decimal"
      autoComplete="off"
      value={text}
      hint={hint}
      error={reading.ok ? null : reading.error}
      onChange={(event) => {
        const typed = event.target.value;
        setText(typed);
        const next = read(typed);
        if (next.ok && next.value !== value) onValue(next.value);
      }}
      onBlur={onLeave}
    />
  );
}

/** How the latest change went. */
function StatusLine({
  status,
  onRetry,
}: {
  readonly status: PaperSettingsStatus;
  readonly onRetry: () => void;
}) {
  const m = useMessages();
  switch (status.kind) {
    case 'idle':
    case 'waiting':
      return null;
    case 'saving':
      return (
        <p className="flex items-center gap-1.5 text-caption text-text-secondary">
          <LoadingIndicator size={12} />
          {m.common.saving}
        </p>
      );
    case 'saved':
      return (
        <p className="flex items-center gap-1 text-caption text-up">
          <Check size={12} aria-hidden />
          {m.common.saved}
        </p>
      );
    case 'failed':
      return (
        <div className="flex flex-wrap items-center gap-x-2">
          <StatusMessage tone="error">{m.paper.settings.notSaved(status.message)}</StatusMessage>
          <button
            type="button"
            onClick={onRetry}
            className="text-caption text-text-secondary underline underline-offset-2 hover:text-text coarse:min-h-11"
          >
            {m.common.tryAgain}
          </button>
        </div>
      );
    case 'reloaded':
      return <StatusMessage tone="error">{m.paper.settings.reloadedNotice}</StatusMessage>;
  }
}

/** The commission each order pays: its kind, and the amount for the kinds that take one. */
function CommissionFields({
  writer,
  account,
}: {
  readonly writer: PaperSettingsWriter;
  readonly account: PaperAccount;
}) {
  const m = useMessages();
  const s = m.paper.settings;
  const commission = writer.settings.commission;
  const code = currencyCode(account.currency);
  const held = commission.kind === 'none' ? 0 : commission.value;
  const commissions = COMMISSION_KINDS.map((value) => ({
    value,
    label: s.commissionKinds[value],
  }));
  const pick = (kind: CommissionKind) =>
    writer.change((settings) => ({
      ...settings,
      commission:
        kind === 'none'
          ? { kind }
          : { kind, value: kind === 'percentage' ? Math.min(held, 100) : held },
    }));
  const amount = (value: number) =>
    writer.later((settings) => ({
      ...settings,
      commission: commission.kind === 'none' ? commission : { kind: commission.kind, value },
    }));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="pb-1.5 text-body font-medium">{s.commissionHeading}</legend>
      <div className="max-w-full overflow-x-auto">
        <Segmented
          label={s.commissionHeading}
          value={commission.kind}
          options={commissions}
          onChange={(kind) => {
            if (kind !== commission.kind) pick(kind);
          }}
        />
      </div>
      {commission.kind === 'fixed_per_order' ? (
        <NumberField
          key="fixed_per_order"
          label={s.amountPerOrder(code)}
          value={commission.value}
          read={(text) =>
            readNumber(text, 0, Number.MAX_VALUE, s.errors.zeroOrMore, s.errors.enterNumber)
          }
          onValue={amount}
          onLeave={() => writer.now()}
        />
      ) : null}
      {commission.kind === 'percentage' ? (
        <NumberField
          key="percentage"
          label={s.percentOfOrder}
          value={commission.value}
          read={(text) => readNumber(text, 0, 100, s.errors.percentRange, s.errors.enterNumber)}
          onValue={amount}
          onLeave={() => writer.now()}
        />
      ) : null}
      {commission.kind === 'per_contract' ? (
        <NumberField
          key="per_contract"
          label={s.amountPerUnit(code)}
          hint={s.perUnitHint}
          value={commission.value}
          read={(text) =>
            readNumber(text, 0, Number.MAX_VALUE, s.errors.zeroOrMore, s.errors.enterNumber)
          }
          onValue={amount}
          onLeave={() => writer.now()}
        />
      ) : null}
    </fieldset>
  );
}

/** Every field of the account's settings, and how the latest change went. */
export function AccountSettings({
  account,
  timer,
}: {
  readonly account: PaperAccount;
  readonly timer: Timer;
}) {
  const m = useMessages();
  const s = m.paper.settings;
  const messagesRef = useRef(m);
  messagesRef.current = m;
  const api = useApi();
  const queryClient = useQueryClient();
  const [writer] = useState(
    () =>
      new PaperSettingsWriter({
        account,
        write: (id, body) => api.call(API_ROUTES.paper.updateAccount, { params: { id }, body }),
        reload: (id) =>
          api.call(API_ROUTES.paper.account, { params: { id } }).then((state) => state.account),
        changed: () => void queryClient.invalidateQueries({ queryKey: PAPER_KEY }),
        isConflict: (error) => isApiFailure(error, 'revision_conflict'),
        describe: (error) => failureMessage(error, messagesRef.current),
        timer,
      }),
  );
  useSyncExternalStore(writer.subscribe, writer.version);
  // What waits for its pause is written when the sheet closes.
  useEffect(() => () => writer.now(), [writer]);
  const settings: PaperAccountSettings = writer.settings;
  const toggle = (key: 'showPositionsOnChart' | 'showOrdersOnChart') => (checked: boolean) =>
    writer.change((held) => ({ ...held, [key]: checked }));
  return (
    <div className="flex flex-col gap-5">
      <div key={writer.generation} className="flex flex-col gap-5">
        <CommissionFields writer={writer} account={account} />
        <fieldset className="flex flex-col gap-2">
          <legend className="pb-0.5 text-body font-medium">{s.leverageHeading}</legend>
          <p className="text-caption text-text-secondary">{s.leverageHint}</p>
          <div className="grid grid-cols-2 gap-3">
            {LEVERAGE_KEYS.map((key) => (
              <NumberField
                key={key}
                label={s.leverageKinds[key]}
                value={settings.leverage[key]}
                read={(text) =>
                  readNumber(text, 1, Number.MAX_VALUE, s.errors.oneOrMore, s.errors.enterNumber)
                }
                onValue={(value) =>
                  writer.later((held) => ({
                    ...held,
                    leverage: { ...held.leverage, [key]: value },
                  }))
                }
                onLeave={() => writer.now()}
              />
            ))}
          </div>
        </fieldset>
        <NumberField
          label={s.slippageLabel}
          hint={s.slippageHint}
          value={settings.slippageTicks}
          read={(text) =>
            readNumber(text, 0, Number.MAX_VALUE, s.errors.zeroOrMore, s.errors.enterNumber)
          }
          onValue={(value) => writer.later((held) => ({ ...held, slippageTicks: value }))}
          onLeave={() => writer.now()}
        />
      </div>
      <fieldset className="flex flex-col">
        <legend className="pb-1 text-body font-medium">{s.onChartHeading}</legend>
        <Switch
          label={s.positionsLabel}
          checked={settings.showPositionsOnChart}
          onChange={toggle('showPositionsOnChart')}
        />
        <Switch
          label={s.workingOrdersLabel}
          checked={settings.showOrdersOnChart}
          onChange={toggle('showOrdersOnChart')}
        />
      </fieldset>
      <StatusLine status={writer.status} onRetry={() => writer.retry()} />
    </div>
  );
}
