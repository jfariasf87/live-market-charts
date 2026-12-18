// Ported from DegenView src/ui/paper/panel/mod.rs (the panel: the account's figures, the ticket,
// the sections) and src/ui/paper/header.rs (the figures shown) (GPL-3.0-only).
// The paper trading panel: the account picker, the account's equity, free funds and profit, the
// order ticket for the charted market, and its positions, orders, fills and trades. Every state is
// said: loading, a failure with Try again, no account yet.
import { money, pnlTone, signedMoney } from '@md/core/paper/format';
import type { MarketRef } from '@md/protocol/base';
import type { PaperAccountList, PaperAccountState } from '@md/protocol/paper';
import { useQuery } from '@tanstack/react-query';
import { ServerCrash, Wallet, X } from 'lucide-react';
import { useState } from 'react';
import { useExtensions } from '../../app/extensions.ts';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import type { Timer } from '../../ws/socket.ts';
import { AccountMenu, NewAccountButton } from './AccountMenu.tsx';
import {
  accountStateQuery,
  accountsQuery,
  failureMessage,
  fillsQuery,
  tradesQuery,
} from './api.ts';
import { OrderTicket } from './OrderTicket.tsx';
import { FillsList, OrdersList, PositionsList, TradesList } from './tables.tsx';

type Section = 'positions' | 'orders' | 'fills' | 'trades';

function toneClass(value: number): string {
  const tone = pnlTone(value);
  if (tone === 'profit') return 'text-up';
  if (tone === 'loss') return 'text-down';
  return 'text-text';
}

function Figures({ state }: { readonly state: PaperAccountState }) {
  const m = useMessages();
  const f = m.paper.figures;
  const { metrics, account } = state;
  const { currency } = account;
  const rows: readonly (readonly [string, string, string])[] = [
    [f.equity, money(metrics.equity, currency), 'text-text'],
    [f.available, money(metrics.availableFunds, currency), 'text-text'],
    [f.openProfit, signedMoney(metrics.unrealizedPnl, currency), toneClass(metrics.unrealizedPnl)],
    [f.realized, signedMoney(metrics.realizedPnl, currency), toneClass(metrics.realizedPnl)],
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
      {rows.map(([label, value, tone]) => (
        <div key={label} className="flex min-w-0 flex-col">
          <dt className="text-caption text-text-secondary">{label}</dt>
          <dd className={cx('truncate font-semibold tabular-nums', tone)}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function History({
  section,
  state,
}: {
  readonly section: 'fills' | 'trades';
  readonly state: PaperAccountState;
}) {
  const m = useMessages();
  const api = useApi();
  const id = state.account.id;
  const fills = useQuery({ ...fillsQuery(api, id), enabled: section === 'fills' });
  const trades = useQuery({ ...tradesQuery(api, id), enabled: section === 'trades' });
  const query = section === 'fills' ? fills : trades;
  if (query.isPending) return <LoadingIndicator size={20} label={m.paper.loadingHistory} />;
  if (query.isError) {
    return (
      <div className="flex flex-col items-start gap-2 py-2">
        <p className="text-caption text-text-secondary">{failureMessage(query.error, m)}</p>
        <Button tone="quiet" onClick={() => void query.refetch()}>
          {m.common.tryAgain}
        </Button>
      </div>
    );
  }
  return section === 'fills' ? (
    <FillsList fills={fills.data?.items ?? []} currency={state.account.currency} />
  ) : (
    <TradesList trades={trades.data?.items ?? []} currency={state.account.currency} />
  );
}

function AccountView({
  list,
  market,
  timer,
}: {
  readonly list: PaperAccountList;
  readonly market: MarketRef;
  readonly timer: Timer;
}) {
  const m = useMessages();
  const api = useApi();
  const selected = list.accounts.find((each) => each.id === list.selectedId) ?? list.accounts[0];
  const state = useQuery({
    ...accountStateQuery(api, selected?.id ?? ''),
    enabled: selected !== undefined,
  });
  const [section, setSection] = useState<Section>('positions');

  if (selected === undefined) {
    return (
      <EmptyState
        icon={<Wallet size={28} aria-hidden />}
        title={m.paper.emptyTitle}
        message={m.paper.emptyMessage}
        action={<NewAccountButton />}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <AccountMenu list={list} account={state.data?.account ?? selected} timer={timer} />
      {state.isPending ? (
        <LoadingIndicator size={24} label={m.paper.loadingAccount} />
      ) : state.isError ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-text-secondary">{failureMessage(state.error, m)}</p>
          <Button onClick={() => void state.refetch()}>{m.common.tryAgain}</Button>
        </div>
      ) : (
        <>
          <Figures state={state.data} />
          <OrderTicket market={market} state={state.data} />
          <div className="max-w-full overflow-x-auto">
            <Segmented
              label={m.paper.sectionsLabel}
              value={section}
              options={[
                {
                  value: 'positions',
                  label: m.paper.sections.positions(state.data.positions.length),
                },
                { value: 'orders', label: m.paper.sections.orders(state.data.openOrders.length) },
                { value: 'fills', label: m.paper.sections.fills },
                { value: 'trades', label: m.paper.sections.trades },
              ]}
              onChange={setSection}
            />
          </div>
          {section === 'positions' ? <PositionsList state={state.data} /> : null}
          {section === 'orders' ? <OrdersList state={state.data} /> : null}
          {section === 'fills' || section === 'trades' ? (
            <History section={section} state={state.data} />
          ) : null}
        </>
      )}
    </div>
  );
}

export interface PaperPanelProps {
  readonly market: MarketRef;
  /**
   * Beside the charts on a wide screen; over their right side where two panels beside them would
   * leave the charts too little room; over the whole screen on a phone.
   */
  readonly variant: 'side' | 'overlay' | 'sheet';
  readonly onClose: () => void;
  /** The page's waits: the poll's, and the pause before a typed setting is written. */
  readonly timer: Timer;
}

/** The paper trading panel. */
export function PaperPanel({ market, variant, onClose, timer }: PaperPanelProps) {
  const m = useMessages();
  const api = useApi();
  const Notice = useExtensions().paperNotice;
  const accounts = useQuery(accountsQuery(api));
  return (
    <aside
      aria-label={m.paper.panelAria}
      className={cx(
        'flex min-h-0 flex-col bg-chrome',
        variant === 'side' && 'w-[340px] shrink-0 border-s border-separator',
        variant === 'overlay' &&
          'absolute inset-y-0 end-0 z-30 w-[min(340px,100%)] border-s border-separator shadow-float',
        variant === 'sheet' && 'fixed inset-0 z-40',
      )}
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-separator px-3 coarse:h-14">
        <h2 className="flex-1 font-semibold">{m.paper.panelTitle}</h2>
        <button
          type="button"
          aria-label={m.paper.closePanelAria}
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
        >
          <X size={16} aria-hidden />
        </button>
      </header>
      {Notice === undefined ? null : <Notice />}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {accounts.isPending ? (
          <div className="flex justify-center py-8">
            <LoadingIndicator size={28} label={m.paper.loadingPanel} />
          </div>
        ) : accounts.isError ? (
          <EmptyState
            icon={<ServerCrash size={28} aria-hidden />}
            title={m.paper.loadFailedTitle}
            message={failureMessage(accounts.error, m)}
            action={<Button onClick={() => void accounts.refetch()}>{m.common.tryAgain}</Button>}
          />
        ) : (
          <AccountView list={accounts.data} market={market} timer={timer} />
        )}
      </div>
    </aside>
  );
}
