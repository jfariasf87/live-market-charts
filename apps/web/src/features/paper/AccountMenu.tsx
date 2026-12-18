// Ported from DegenView src/ui/paper/account_sheet.rs (the account sheets: new, rename, reset,
// delete) and src/ui/paper/header.rs (the account picker) (GPL-3.0-only).
// The panel's account picker, as wide as its rows, with the account's actions under it: New
// Account, Rename, Account Settings, Reset and Delete. Reset and Delete ask first; every sheet
// says what failed.
import { currencyCode, money, PAPER_CURRENCIES } from '@md/core/paper/format';
import { parseDecimal } from '@md/core/paper/ticket';
import { DEFAULT_INITIAL_BALANCE } from '@md/core/paper/types';
import type { PaperAccount, PaperAccountList, PaperCurrency } from '@md/protocol/paper';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  Pencil,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { Dialog, DropdownMenu } from 'radix-ui';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextField } from '../../ui/TextField.tsx';
import type { Timer } from '../../ws/socket.ts';
import { AccountSettings } from './AccountSettings.tsx';
import { ACCOUNTS_KEY, failureMessage, PAPER_KEY } from './api.ts';

const CURRENCIES = PAPER_CURRENCIES.map((currency) => ({
  value: currency,
  label: currencyCode(currency),
}));

/** A starting balance as typed, when it is one. */
function balanceOf(text: string): number | undefined {
  const value = parseDecimal(text, false);
  return value !== undefined && value > 0 ? value : undefined;
}

type Sheet = 'create' | 'rename' | 'settings' | 'reset' | 'delete' | null;

/** The frame of an account sheet: a title, a line of what it does, its form. */
function SheetDialog({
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
        <Dialog.Content className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(420px,calc(100vw-24px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float">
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

/** A new account's or a reset's currency and starting balance. */
function BalanceSheet({
  mode,
  account,
  onDone,
}: {
  readonly mode: 'create' | 'reset';
  readonly account: PaperAccount | undefined;
  readonly onDone: () => void;
}) {
  const m = useMessages();
  const a = m.paper.accountMenu;
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState<PaperCurrency>(account?.currency ?? 'usd');
  const [balanceText, setBalanceText] = useState(
    String(account?.initialBalance ?? DEFAULT_INITIAL_BALANCE),
  );
  const balance = balanceOf(balanceText);
  const save = useMutation({
    mutationFn: async () => {
      if (balance === undefined) throw new Error('No balance.');
      if (mode === 'reset' && account !== undefined) {
        await api.call(API_ROUTES.paper.resetAccount, {
          params: { id: account.id },
          body: { revision: account.revision, currency, initialBalance: balance },
        });
        return;
      }
      const trimmed = name.trim();
      await api.call(API_ROUTES.paper.createAccount, {
        body: {
          ...(trimmed === '' ? {} : { name: trimmed }),
          currency,
          initialBalance: balance,
        },
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PAPER_KEY });
      onDone();
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (balance !== undefined && !save.isPending) save.mutate();
  };
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      {mode === 'create' ? (
        <TextField
          label={a.nameLabel}
          placeholder={a.namePlaceholder}
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      ) : null}
      <div className="flex flex-col gap-1.5">
        <span className="text-body text-text-secondary">{a.currencyLabel}</span>
        <Segmented
          label={a.currencyLabel}
          value={currency}
          options={CURRENCIES}
          onChange={setCurrency}
        />
      </div>
      <TextField
        label={a.startingBalanceLabel}
        inputMode="decimal"
        value={balanceText}
        error={balanceText.trim() !== '' && balance === undefined ? a.balancePositive : null}
        hint={balance === undefined ? undefined : money(balance, currency)}
        onChange={(event) => setBalanceText(event.target.value)}
      />
      {save.isError ? (
        <StatusMessage tone="error">{failureMessage(save.error, m)}</StatusMessage>
      ) : null}
      <div className="flex justify-end gap-2">
        <Dialog.Close asChild>
          <Button>{m.common.cancel}</Button>
        </Dialog.Close>
        <Button
          submit
          tone={mode === 'reset' ? 'destructive' : 'prominent'}
          busy={save.isPending}
          disabled={balance === undefined}
        >
          {mode === 'reset' ? a.resetAction : m.paper.createAccountButton}
        </Button>
      </div>
    </form>
  );
}

function RenameSheet({
  account,
  onDone,
}: {
  readonly account: PaperAccount;
  readonly onDone: () => void;
}) {
  const m = useMessages();
  const a = m.paper.accountMenu;
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState(account.name);
  const trimmed = name.trim();
  const save = useMutation({
    mutationFn: () =>
      api.call(API_ROUTES.paper.updateAccount, {
        params: { id: account.id },
        body: { revision: account.revision, name: trimmed },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PAPER_KEY });
      onDone();
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (trimmed !== '' && !save.isPending) save.mutate();
  };
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <TextField
        label={a.nameLabel}
        maxLength={100}
        value={name}
        error={trimmed === '' ? a.nameRequired : null}
        onChange={(event) => setName(event.target.value)}
      />
      {save.isError ? (
        <StatusMessage tone="error">{failureMessage(save.error, m)}</StatusMessage>
      ) : null}
      <div className="flex justify-end gap-2">
        <Dialog.Close asChild>
          <Button>{m.common.cancel}</Button>
        </Dialog.Close>
        <Button submit tone="prominent" busy={save.isPending} disabled={trimmed === ''}>
          {a.renameAction}
        </Button>
      </div>
    </form>
  );
}

export interface AccountMenuProps {
  readonly list: PaperAccountList;
  /** The account the panel shows. */
  readonly account: PaperAccount;
  /** The wait before a typed setting is written. */
  readonly timer: Timer;
}

/** The account picker and the account's actions. */
export function AccountMenu({ list, account, timer }: AccountMenuProps) {
  const m = useMessages();
  const a = m.paper.accountMenu;
  const api = useApi();
  const queryClient = useQueryClient();
  const [sheet, setSheet] = useState<Sheet>(null);
  const close = () => setSheet(null);
  const select = useMutation({
    mutationFn: (id: string) => api.call(API_ROUTES.paper.selectAccount, { params: { id } }),
    onSuccess: (selected) => queryClient.setQueryData(ACCOUNTS_KEY, selected),
  });
  const remove = useMutation({
    mutationFn: (held: PaperAccount) =>
      api.call(API_ROUTES.paper.removeAccount, {
        params: { id: held.id },
        query: { revision: held.revision },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PAPER_KEY });
      close();
    },
  });

  return (
    <>
      <Menu
        trigger={
          <button
            type="button"
            aria-label={a.triggerAria}
            className="flex h-8 min-w-0 items-center gap-1.5 rounded-md px-2 font-semibold hover:bg-hover data-[state=open]:bg-selected coarse:h-11"
          >
            <span className="truncate">{account.name}</span>
            <ChevronDown size={14} aria-hidden className="shrink-0 text-text-secondary" />
          </button>
        }
      >
        {list.accounts.map((each) => (
          <DropdownMenu.Item
            key={each.id}
            onSelect={() => {
              if (each.id !== account.id) select.mutate(each.id);
            }}
            className="flex h-7 cursor-default select-none items-center gap-2 whitespace-nowrap rounded-md px-2 outline-none data-[highlighted]:bg-selected coarse:h-11"
          >
            <span className="w-3.5 text-text-secondary">
              {each.id === account.id ? <Check size={14} aria-hidden /> : null}
            </span>
            <span className="max-w-64 truncate">{each.name}</span>
            <span className="ms-auto ps-4 text-caption text-text-tertiary">
              {currencyCode(each.currency)}
            </span>
          </DropdownMenu.Item>
        ))}
        <MenuSeparator />
        <MenuItem icon={<Plus size={14} aria-hidden />} onSelect={() => setSheet('create')}>
          {a.newAccount}
        </MenuItem>
        <MenuItem icon={<Pencil size={14} aria-hidden />} onSelect={() => setSheet('rename')}>
          {a.rename}
        </MenuItem>
        <MenuItem
          icon={<SlidersHorizontal size={14} aria-hidden />}
          onSelect={() => setSheet('settings')}
        >
          {a.accountSettings}
        </MenuItem>
        <MenuItem icon={<RotateCcw size={14} aria-hidden />} onSelect={() => setSheet('reset')}>
          {a.reset}
        </MenuItem>
        <MenuItem
          destructive
          icon={<Trash2 size={14} aria-hidden />}
          onSelect={() => setSheet('delete')}
        >
          {a.delete}
        </MenuItem>
      </Menu>
      {select.isError ? (
        <StatusMessage tone="error">{failureMessage(select.error, m)}</StatusMessage>
      ) : null}

      <SheetDialog
        open={sheet === 'create'}
        onOpenChange={(open) => setSheet(open ? 'create' : null)}
        title={a.newTitle}
        description={a.newDescription}
      >
        <BalanceSheet mode="create" account={undefined} onDone={close} />
      </SheetDialog>
      <SheetDialog
        open={sheet === 'rename'}
        onOpenChange={(open) => setSheet(open ? 'rename' : null)}
        title={a.renameTitle}
        description={a.renameDescription}
      >
        <RenameSheet account={account} onDone={close} />
      </SheetDialog>
      <SheetDialog
        open={sheet === 'settings'}
        onOpenChange={(open) => setSheet(open ? 'settings' : null)}
        title={a.settingsTitle}
        description={a.settingsDescription(account.name)}
      >
        <AccountSettings account={account} timer={timer} />
      </SheetDialog>
      <SheetDialog
        open={sheet === 'reset'}
        onOpenChange={(open) => setSheet(open ? 'reset' : null)}
        title={a.resetTitle(account.name)}
        description={a.resetDescription}
      >
        <BalanceSheet mode="reset" account={account} onDone={close} />
      </SheetDialog>
      <ConfirmDialog
        open={sheet === 'delete'}
        onOpenChange={(open) => setSheet(open ? 'delete' : null)}
        title={a.deleteTitle(account.name)}
        message={remove.isError ? failureMessage(remove.error, m) : a.deleteMessage}
        action={m.common.delete}
        destructive
        busy={remove.isPending}
        onAction={() => remove.mutate(account)}
      />
    </>
  );
}

/** Create Account, for a panel with no account yet. */
export function NewAccountButton() {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button tone="prominent" icon={<Plus size={14} aria-hidden />} onClick={() => setOpen(true)}>
        {m.paper.createAccountButton}
      </Button>
      <SheetDialog
        open={open}
        onOpenChange={setOpen}
        title={m.paper.accountMenu.newTitle}
        description={m.paper.accountMenu.newDescription}
      >
        <BalanceSheet mode="create" account={undefined} onDone={() => setOpen(false)} />
      </SheetDialog>
    </>
  );
}
