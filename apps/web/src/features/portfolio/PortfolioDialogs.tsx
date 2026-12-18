// Ported from DegenView src/ui/portfolio/sheets.rs (`show_create`, `show_manage`) (GPL-3.0-only).
// New Portfolio (a name and a base currency; a name another portfolio has is refused before it is
// sent) and Manage Portfolios (move up and down, rename, archive, duplicate, delete). Moving is two
// buttons rather than a drag, so it works the same by tap.
import { isDuplicateName, MAX_NAME_LENGTH } from '@md/core/portfolio/types';
import {
  PortfolioCurrency as Currencies,
  type Portfolio,
  type PortfolioCurrency,
} from '@md/protocol/portfolio';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, ArrowDown, ArrowUp, Copy, Trash2 } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { CURRENCY_LABELS, failureMessage, PORTFOLIO_KEY } from './api.ts';

const CURRENCIES = Currencies.options.map((currency) => ({
  value: currency,
  label: CURRENCY_LABELS[currency],
}));

function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(520px,calc(100vw-24px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float">
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-body font-semibold">{title}</Dialog.Title>
            <Dialog.Description className="text-caption text-text-secondary">
              {description}
            </Dialog.Description>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CreateForm({
  portfolios,
  onCreated,
}: {
  readonly portfolios: readonly Portfolio[];
  readonly onCreated: (portfolio: Portfolio) => void;
}) {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState<PortfolioCurrency>('usd');
  const taken = isDuplicateName(
    name,
    portfolios.map((each) => each.name),
  );
  const blank = name.trim() === '';
  const create = useMutation({
    mutationFn: () =>
      api.call(API_ROUTES.portfolio.create, {
        body: { name: name.trim(), baseCurrency: currency },
      }),
    onSuccess: async (portfolio) => {
      await queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY });
      onCreated(portfolio);
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!blank && !taken && !create.isPending) create.mutate();
  };
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <TextField
        label={m.portfolio.dialogs.nameLabel}
        placeholder={m.portfolio.dialogs.namePlaceholder}
        maxLength={MAX_NAME_LENGTH}
        value={name}
        error={taken ? m.portfolio.dialogs.duplicateName : null}
        onChange={(event) => setName(event.target.value)}
      />
      <div className="flex flex-col gap-1.5">
        <span className="text-body text-text-secondary">
          {m.portfolio.dialogs.baseCurrencyLabel}
        </span>
        <Segmented
          label={m.portfolio.dialogs.baseCurrencyLabel}
          value={currency}
          options={CURRENCIES}
          onChange={setCurrency}
        />
      </div>
      {create.isError ? (
        <StatusMessage tone="error">{failureMessage(create.error, m)}</StatusMessage>
      ) : null}
      <div className="flex justify-end gap-2">
        <Dialog.Close asChild>
          <Button>{m.common.cancel}</Button>
        </Dialog.Close>
        <Button submit tone="prominent" busy={create.isPending} disabled={blank || taken}>
          {m.portfolio.page.createPortfolio}
        </Button>
      </div>
    </form>
  );
}

/** The New Portfolio sheet. */
export function NewPortfolioDialog({
  open,
  onOpenChange,
  portfolios,
  onCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly portfolios: readonly Portfolio[];
  readonly onCreated: (portfolio: Portfolio) => void;
}) {
  const m = useMessages();
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={m.portfolio.dialogs.newTitle}
      description={m.portfolio.dialogs.newDescription}
    >
      <CreateForm
        portfolios={portfolios}
        onCreated={(portfolio) => {
          onOpenChange(false);
          onCreated(portfolio);
        }}
      />
    </Sheet>
  );
}

function ManagedRow({
  portfolio,
  portfolios,
  index,
  viewing,
  onDelete,
}: {
  readonly portfolio: Portfolio;
  readonly portfolios: readonly Portfolio[];
  readonly index: number;
  readonly viewing: boolean;
  readonly onDelete: (portfolio: Portfolio) => void;
}) {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState(portfolio.name);
  const others = portfolios.filter((each) => each.id !== portfolio.id).map((each) => each.name);
  const taken = isDuplicateName(name, others);
  const refresh = () => queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY });
  const update = useMutation({
    mutationFn: (change: { readonly name?: string; readonly archived?: boolean }) =>
      api.call(API_ROUTES.portfolio.update, {
        params: { id: portfolio.id },
        body: { revision: portfolio.revision, ...change },
      }),
    onSettled: refresh,
  });
  const move = useMutation({
    mutationFn: (by: -1 | 1) => {
      const ids = portfolios.map((each) => each.id);
      const [moved] = ids.splice(index, 1);
      if (moved !== undefined) ids.splice(index + by, 0, moved);
      return api.call(API_ROUTES.portfolio.reorder, { body: { ids } });
    },
    onSettled: refresh,
  });
  const duplicate = useMutation({
    mutationFn: () => api.call(API_ROUTES.portfolio.duplicate, { params: { id: portfolio.id } }),
    onSettled: refresh,
  });
  const rename = () => {
    const trimmed = name.trim();
    if (trimmed === portfolio.name) return;
    // A clash or a blank is put back rather than sent (`show_manage`).
    if (trimmed === '' || taken) {
      setName(portfolio.name);
      return;
    }
    update.mutate({ name: trimmed });
  };
  const failure = update.error ?? move.error ?? duplicate.error;
  return (
    <li className="flex flex-col gap-2 rounded-card border border-card-border bg-card p-3">
      <div className="flex items-end gap-2">
        <TextField
          className="min-w-0 flex-1"
          label={m.portfolio.dialogs.portfolioNameLabel(index + 1)}
          maxLength={MAX_NAME_LENGTH}
          value={name}
          error={taken ? m.portfolio.dialogs.duplicateName : null}
          onChange={(event) => setName(event.target.value)}
          onBlur={rename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') rename();
            if (event.key === 'Escape') setName(portfolio.name);
          }}
        />
        <span className="pb-2 text-caption text-text-secondary">
          {CURRENCY_LABELS[portfolio.baseCurrency]}
          {viewing ? m.portfolio.dialogs.viewingSuffix : ''}
          {portfolio.archived ? m.portfolio.dialogs.archivedSuffix : ''}
        </span>
      </div>
      <div className="flex flex-wrap gap-1">
        <Button
          tone="quiet"
          aria-label={m.portfolio.dialogs.moveUpAria(portfolio.name)}
          icon={<ArrowUp size={14} aria-hidden />}
          disabled={index === 0 || move.isPending}
          onClick={() => move.mutate(-1)}
        />
        <Button
          tone="quiet"
          aria-label={m.portfolio.dialogs.moveDownAria(portfolio.name)}
          icon={<ArrowDown size={14} aria-hidden />}
          disabled={index === portfolios.length - 1 || move.isPending}
          onClick={() => move.mutate(1)}
        />
        <Button
          tone="quiet"
          icon={<Archive size={14} aria-hidden />}
          busy={update.isPending && update.variables?.archived !== undefined}
          onClick={() => update.mutate({ archived: !portfolio.archived })}
        >
          {portfolio.archived ? m.portfolio.dialogs.unarchive : m.portfolio.dialogs.archive}
        </Button>
        <Button
          tone="quiet"
          icon={<Copy size={14} aria-hidden />}
          busy={duplicate.isPending}
          onClick={() => duplicate.mutate()}
        >
          {m.portfolio.dialogs.duplicate}
        </Button>
        <Button
          tone="quiet"
          className="text-down"
          icon={<Trash2 size={14} aria-hidden />}
          onClick={() => onDelete(portfolio)}
        >
          {m.common.delete}
        </Button>
      </div>
      {failure === null ? null : (
        <StatusMessage tone="error">{failureMessage(failure, m)}</StatusMessage>
      )}
    </li>
  );
}

/** The Manage Portfolios sheet. */
export function ManagePortfoliosDialog({
  open,
  onOpenChange,
  portfolios,
  viewing,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly portfolios: readonly Portfolio[];
  /** The portfolio the page shows, if one. */
  readonly viewing: string | undefined;
}) {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState<Portfolio | null>(null);
  const remove = useMutation({
    mutationFn: (portfolio: Portfolio) =>
      api.call(API_ROUTES.portfolio.remove, {
        params: { id: portfolio.id },
        query: { revision: portfolio.revision },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY });
      setDeleting(null);
    },
  });
  return (
    <>
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
        title={m.portfolio.dialogs.manageTitle}
        description={m.portfolio.dialogs.manageDescription}
      >
        <ul className="flex flex-col gap-2" aria-label={m.portfolio.dialogs.portfoliosAria}>
          {portfolios.map((portfolio, index) => (
            <ManagedRow
              key={`${portfolio.id}-${portfolio.revision}`}
              portfolio={portfolio}
              portfolios={portfolios}
              index={index}
              viewing={portfolio.id === viewing}
              onDelete={setDeleting}
            />
          ))}
        </ul>
        <div className="flex justify-end">
          <Dialog.Close asChild>
            <Button tone="prominent">{m.common.done}</Button>
          </Dialog.Close>
        </div>
      </Sheet>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        title={m.portfolio.dialogs.deleteTitle(deleting?.name ?? m.portfolio.dialogs.fallbackName)}
        message={
          remove.isError ? failureMessage(remove.error, m) : m.portfolio.dialogs.deleteMessage
        }
        action={m.common.delete}
        destructive
        busy={remove.isPending}
        onAction={() => {
          if (deleting !== null) remove.mutate(deleting);
        }}
      />
    </>
  );
}
