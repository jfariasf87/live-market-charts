// Ported from DegenView src/ui/portfolio/tab/{mod.rs,bar.rs} and src/ui/portfolio/empty.rs
// (GPL-3.0-only), after docs/portfolio-page.md.
// The Portfolio page (`/portfolio`): the bar (the portfolio picker with All Portfolios, New and
// Manage; the currency; privacy; Import or Export; Add Transaction), the section bar (Overview,
// Holdings, Transactions, Statistics) and the section. The link holds the portfolio, the currency
// and the section, so a reload opens the same page. With no portfolio at all, Create Portfolio is
// the only control. Privacy is the `portfolioPrivacy` setting, the same on every device.

import { LOCAL_ZONE } from '@md/core/format';
import { PortfolioValueFormatter } from '@md/core/portfolio/format';
import {
  PortfolioCurrency as Currencies,
  type Portfolio,
  type PortfolioCurrency,
  type PortfolioHoldings,
  type PortfolioSelection,
} from '@md/protocol/portfolio';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  FolderCog,
  Plus,
  ServerCrash,
  Upload,
  Wallet,
} from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { useTimeZone, zoneShows } from '../settings/zone.ts';
import {
  browserDownload,
  browserTimeZone,
  CURRENCY_LABELS,
  failureMessage,
  holdingsQuery,
  type PortfolioSeams,
  portfoliosQuery,
} from './api.ts';
import { ImportDialog } from './ImportDialog.tsx';
import { ManagePortfoliosDialog, NewPortfolioDialog } from './PortfolioDialogs.tsx';
import { usePortfolioPrivacy } from './privacy.ts';
import { Holdings, Overview, Statistics, Transactions } from './sections.tsx';
import { TransactionEditor } from './TransactionEditor.tsx';

const SECTION_IDS = ['overview', 'holdings', 'transactions', 'statistics'] as const;
type Section = (typeof SECTION_IDS)[number];

const wallClock = () => Date.now();

/** How current the valuation's prices are, as a dot and a line (DegenView's `PriceStatus`). */
function PriceStatusLine({
  holdings,
  baseCurrency,
  onShowIn,
}: {
  readonly holdings: PortfolioHoldings;
  /** The currency the selection can be shown in when the one asked for cannot be. */
  readonly baseCurrency: PortfolioCurrency;
  readonly onShowIn: (currency: PortfolioCurrency) => void;
}) {
  const m = useMessages();
  const { priceStatus, currency } = holdings;
  if (priceStatus === 'unavailable') {
    return (
      <div className="flex flex-wrap items-center gap-2" role="status">
        <span aria-hidden className="size-2 rounded-full bg-down" />
        <span className="text-caption">
          {m.portfolio.priceStatus.unavailable(CURRENCY_LABELS[currency])}
        </span>
        {currency === baseCurrency ? null : (
          <Button tone="quiet" onClick={() => onShowIn(baseCurrency)}>
            {m.portfolio.priceStatus.showIn(CURRENCY_LABELS[baseCurrency])}
          </Button>
        )}
      </div>
    );
  }
  const text =
    priceStatus === 'live'
      ? m.portfolio.priceStatus.live
      : priceStatus === 'cached'
        ? m.portfolio.priceStatus.cached
        : m.portfolio.priceStatus.partial;
  return (
    <div className="flex items-center gap-2" role="status">
      <span
        aria-hidden
        className={cx('size-2 rounded-full', priceStatus === 'live' ? 'bg-up' : 'bg-caution')}
      />
      <span className="text-caption text-text-secondary">{text}</span>
    </div>
  );
}

function SectionView({
  section,
  selection,
  portfolios,
  format,
  timeZone,
  onAdd,
  onImport,
  onShowIn,
}: {
  readonly section: Section;
  readonly selection: PortfolioSelection;
  readonly portfolios: readonly Portfolio[];
  readonly format: (currency: PortfolioCurrency) => PortfolioValueFormatter;
  readonly timeZone: string;
  readonly onAdd: (() => void) | undefined;
  readonly onImport: () => void;
  readonly onShowIn: (currency: PortfolioCurrency) => void;
}) {
  const m = useMessages();
  const api = useApi();
  const holdings = useQuery(holdingsQuery(api, selection));
  if (holdings.isPending) {
    return (
      <div className="flex justify-center py-10">
        <LoadingIndicator size={28} label={m.portfolio.page.valuing} />
      </div>
    );
  }
  if (holdings.isError) {
    return (
      <EmptyState
        icon={<ServerCrash size={28} aria-hidden />}
        title={m.portfolio.page.valuationFailedTitle}
        message={failureMessage(holdings.error, m)}
        action={<Button onClick={() => void holdings.refetch()}>{m.common.tryAgain}</Button>}
      />
    );
  }
  const valued = holdings.data;
  const shown = format(valued.currency);
  const empty = valued.holdings.length === 0 && valued.closedPositions.length === 0;
  if (empty && valued.priceStatus !== 'unavailable' && section !== 'transactions') {
    return (
      <EmptyState
        icon={<Wallet size={28} aria-hidden />}
        title={m.portfolio.page.noTransactionsTitle}
        message={m.portfolio.page.noTransactionsMessage}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {onAdd === undefined ? null : (
              <Button tone="prominent" icon={<Plus size={14} aria-hidden />} onClick={onAdd}>
                {m.portfolio.page.addTransaction}
              </Button>
            )}
            <Button icon={<Download size={14} aria-hidden />} onClick={onImport}>
              {m.portfolio.page.importEllipsis}
            </Button>
          </div>
        }
      />
    );
  }
  const baseCurrency =
    selection.portfolioId === undefined ? 'usd' : (portfolios[0]?.baseCurrency ?? 'usd');
  return (
    <div className="flex flex-col gap-3">
      <PriceStatusLine holdings={valued} baseCurrency={baseCurrency} onShowIn={onShowIn} />
      {section === 'overview' ? (
        <Overview selection={selection} holdings={valued} format={shown} timeZone={timeZone} />
      ) : null}
      {section === 'holdings' ? <Holdings holdings={valued} format={shown} /> : null}
      {section === 'transactions' ? (
        <Transactions portfolios={portfolios} format={shown} now={wallClock} />
      ) : null}
      {section === 'statistics' ? <Statistics selection={selection} format={shown} /> : null}
    </div>
  );
}

/** The Portfolio page. */
export function PortfolioPage({ seams }: { readonly seams?: PortfolioSeams | undefined }) {
  const m = useMessages();
  const api = useApi();
  const list = useQuery(portfoliosQuery(api));
  const [search, setSearch] = useSearchParams();
  const [privacy, togglePrivacy] = usePortfolioPrivacy();
  const [dialog, setDialog] = useState<'new' | 'manage' | 'import' | 'add' | null>(null);
  const [notice, setNotice] = useState<{ readonly ok: boolean; readonly text: string } | null>(
    null,
  );
  const download = seams?.download ?? browserDownload;
  // The daily points take their midnights in the zone times are shown in (UTC for one unknown here).
  const shownZone = useTimeZone();
  const timeZone =
    seams?.timeZone ??
    (shownZone === LOCAL_ZONE ? browserTimeZone() : zoneShows(shownZone) ? shownZone : 'UTC');
  const exported = useMutation({
    mutationFn: (
      query: PortfolioSelection & { readonly kind: 'transactions' | 'holdings' | 'history' },
    ) => api.call(API_ROUTES.portfolio.exportCsv, { query }),
    onSuccess: (file) => {
      download(file);
      setNotice({ ok: true, text: m.portfolio.page.savedFile(file.fileName) });
    },
    onError: (error) => setNotice({ ok: false, text: failureMessage(error, m) }),
  });

  const edit = (change: Readonly<Record<string, string | null>>) => {
    const next = new URLSearchParams(search);
    for (const [key, value] of Object.entries(change)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    setSearch(next, { replace: true });
  };

  if (list.isPending) {
    return (
      <div className="flex h-full items-center justify-center">
        <LoadingIndicator size={32} label={m.portfolio.page.loadingPortfolios} />
      </div>
    );
  }
  if (list.isError) {
    return (
      <EmptyState
        icon={<ServerCrash size={32} aria-hidden />}
        title={m.portfolio.page.loadFailedTitle}
        message={failureMessage(list.error, m)}
        action={<Button onClick={() => void list.refetch()}>{m.common.tryAgain}</Button>}
      />
    );
  }

  const portfolios = list.data.portfolios;
  const newDialog = (
    <NewPortfolioDialog
      open={dialog === 'new'}
      onOpenChange={(open) => setDialog(open ? 'new' : null)}
      portfolios={portfolios}
      onCreated={(portfolio) => edit({ portfolio: portfolio.id, currency: null })}
    />
  );
  if (portfolios.length === 0) {
    return (
      <>
        <EmptyState
          icon={<Wallet size={32} aria-hidden />}
          title={m.portfolio.page.noPortfoliosTitle}
          message={m.portfolio.page.noPortfoliosMessage}
          action={
            <Button
              tone="prominent"
              icon={<Plus size={14} aria-hidden />}
              onClick={() => setDialog('new')}
            >
              {m.portfolio.page.createPortfolio}
            </Button>
          }
        />
        {newDialog}
      </>
    );
  }

  const wanted = search.get('portfolio');
  const active = portfolios.filter((each) => !each.archived);
  const picked =
    wanted === 'all'
      ? undefined
      : (portfolios.find((each) => each.id === wanted) ?? active[0] ?? portfolios[0]);
  const shown = picked === undefined ? active : [picked];
  const currencyParam = Currencies.safeParse(search.get('currency'));
  const currency = currencyParam.success ? currencyParam.data : undefined;
  const selection: PortfolioSelection = {
    ...(picked === undefined ? {} : { portfolioId: picked.id }),
    ...(currency === undefined ? {} : { currency }),
  };
  const shownCurrency = currency ?? picked?.baseCurrency ?? 'usd';
  const sections = SECTION_IDS.map((value) => ({ value, label: m.portfolio.sections[value] }));
  const sectionParam = SECTION_IDS.find((each) => each === search.get('section'));
  const section: Section = sectionParam ?? 'overview';
  const format = (value: PortfolioCurrency) => new PortfolioValueFormatter(value, privacy);
  const onAdd = picked === undefined ? undefined : () => setDialog('add');

  return (
    <div className="mx-auto flex w-full max-w-[1480px] flex-col gap-4 px-4 py-4 sm:px-6">
      <header className="flex flex-wrap items-center gap-2">
        <Menu
          trigger={
            <button
              type="button"
              aria-label={m.portfolio.page.portfolioMenuAria}
              className="flex h-9 min-w-0 max-w-full items-center gap-1.5 rounded-md px-2 text-title font-semibold hover:bg-hover data-[state=open]:bg-selected coarse:h-11"
            >
              <span className="truncate">{picked?.name ?? m.portfolio.page.allPortfolios}</span>
              <ChevronDown size={16} aria-hidden className="shrink-0 text-text-secondary" />
            </button>
          }
        >
          <MenuItem
            icon={
              picked === undefined ? (
                <Check size={14} aria-hidden />
              ) : (
                <span className="inline-block w-3.5" />
              )
            }
            onSelect={() => edit({ portfolio: 'all' })}
          >
            {m.portfolio.page.allPortfolios}
          </MenuItem>
          {portfolios.map((each) => (
            <MenuItem
              key={each.id}
              icon={
                each.id === picked?.id ? (
                  <Check size={14} aria-hidden />
                ) : (
                  <span className="inline-block w-3.5" />
                )
              }
              onSelect={() => edit({ portfolio: each.id })}
            >
              <span className="max-w-72 truncate">{each.name}</span>
              {each.archived ? (
                <span className="text-caption text-text-tertiary">{m.portfolio.page.archived}</span>
              ) : null}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem icon={<Plus size={14} aria-hidden />} onSelect={() => setDialog('new')}>
            {m.portfolio.page.newPortfolioEllipsis}
          </MenuItem>
          <MenuItem icon={<FolderCog size={14} aria-hidden />} onSelect={() => setDialog('manage')}>
            {m.portfolio.page.managePortfoliosEllipsis}
          </MenuItem>
        </Menu>
        <Menu
          trigger={
            <Button
              aria-label={m.portfolio.page.currencyAria}
              icon={<ChevronDown size={14} aria-hidden />}
            >
              {CURRENCY_LABELS[shownCurrency]}
            </Button>
          }
        >
          {Currencies.options.map((each) => (
            <MenuItem
              key={each}
              icon={
                each === shownCurrency ? (
                  <Check size={14} aria-hidden />
                ) : (
                  <span className="inline-block w-3.5" />
                )
              }
              onSelect={() => edit({ currency: each })}
            >
              {CURRENCY_LABELS[each]}
            </MenuItem>
          ))}
        </Menu>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <Button
            tone="quiet"
            aria-label={
              privacy ? m.portfolio.page.showAmountsAria : m.portfolio.page.hideAmountsAria
            }
            aria-pressed={privacy}
            icon={privacy ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
            onClick={togglePrivacy}
          />
          <Menu
            align="end"
            trigger={
              <Button icon={<Upload size={14} aria-hidden />} busy={exported.isPending}>
                {m.portfolio.page.importOrExport}
              </Button>
            }
          >
            <MenuItem
              icon={<Download size={14} aria-hidden />}
              onSelect={() => setDialog('import')}
            >
              {m.portfolio.page.importTransactionsEllipsis}
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              icon={<Upload size={14} aria-hidden />}
              onSelect={() => exported.mutate({ ...selection, kind: 'transactions' })}
            >
              {m.portfolio.page.exportTransactions}
            </MenuItem>
            <MenuItem
              icon={<Upload size={14} aria-hidden />}
              onSelect={() => exported.mutate({ ...selection, kind: 'holdings' })}
            >
              {m.portfolio.page.exportCurrentHoldings}
            </MenuItem>
            <MenuItem
              icon={<Upload size={14} aria-hidden />}
              onSelect={() => exported.mutate({ ...selection, kind: 'history' })}
            >
              {m.portfolio.page.exportPortfolioHistory}
            </MenuItem>
          </Menu>
          {onAdd === undefined ? null : (
            <Button tone="prominent" icon={<Plus size={14} aria-hidden />} onClick={onAdd}>
              {m.portfolio.page.addTransaction}
            </Button>
          )}
        </div>
      </header>

      <div className="overflow-x-auto">
        <Segmented
          label={m.portfolio.sectionsLabel}
          value={section}
          options={sections}
          onChange={(next) => edit({ section: next })}
        />
      </div>

      {notice === null ? null : (
        <StatusMessage tone={notice.ok ? 'success' : 'error'}>{notice.text}</StatusMessage>
      )}

      <SectionView
        key={`${picked?.id ?? 'all'}|${currency ?? ''}`}
        section={section}
        selection={selection}
        portfolios={shown}
        format={format}
        timeZone={timeZone}
        onAdd={onAdd}
        onImport={() => setDialog('import')}
        onShowIn={(next) => edit({ currency: next })}
      />

      {newDialog}
      <ManagePortfoliosDialog
        open={dialog === 'manage'}
        onOpenChange={(open) => setDialog(open ? 'manage' : null)}
        portfolios={portfolios}
        viewing={picked?.id}
      />
      <ImportDialog
        open={dialog === 'import'}
        onOpenChange={(open) => setDialog(open ? 'import' : null)}
        onImported={(count) =>
          setNotice({
            ok: true,
            text: m.portfolio.page.importedNotice(count),
          })
        }
      />
      {picked === undefined || dialog !== 'add' ? null : (
        <TransactionEditor
          portfolioId={picked.id}
          baseCurrency={picked.baseCurrency}
          open
          onOpenChange={(open) => setDialog(open ? 'add' : null)}
          now={wallClock}
        />
      )}
    </div>
  );
}
