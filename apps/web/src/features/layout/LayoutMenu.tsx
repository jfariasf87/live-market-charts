// Toolbar layout menu: lists saved layouts (most recently updated first), switches between them,
// and creates, renames, duplicates, or deletes layouts. Long names truncate cleanly with full
// tooltips; deleting asks through a destructive ConfirmDialog whose Cancel button takes focus.
import type { EntityId } from '@md/protocol/base';
import { Check, ChevronDown, Copy, LayoutDashboard, Pencil, Plus, Trash2 } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { Menu, MenuHeading, MenuItem, MenuSeparator } from '../../ui/Menu.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { ToolbarButton } from '../chart/controls.tsx';
import { useLayoutSession } from './context.tsx';
import { validateLayoutName } from './grid.ts';

/** The name dialog, and why its last submit did not go through (`error`), said inside it. */
type NamePromptState =
  | { readonly kind: 'create'; readonly initial: string; readonly error?: string | null }
  | {
      readonly kind: 'rename';
      readonly id: EntityId;
      readonly initial: string;
      readonly error?: string | null;
    };

const MAX_NAME_CHARS = 48;

function cutName(text: string): string {
  const chars = [...text];
  return chars.length > MAX_NAME_CHARS ? chars.slice(0, MAX_NAME_CHARS).join('') : text;
}

function LayoutNameDialog({
  prompt,
  busy,
  onCancel,
  onSubmit,
}: {
  readonly prompt: NamePromptState | null;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (prompt: NamePromptState, name: string) => void;
}) {
  return (
    <Dialog.Root
      open={prompt !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        {prompt === null ? null : (
          <LayoutNameForm prompt={prompt} busy={busy} onSubmit={onSubmit} />
        )}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function LayoutNameForm({
  prompt,
  busy,
  onSubmit,
}: {
  readonly prompt: NamePromptState;
  readonly busy: boolean;
  readonly onSubmit: (prompt: NamePromptState, name: string) => void;
}) {
  const m = useMessages();
  const [text, setText] = useState(prompt.initial);
  const formRef = useRef<HTMLFormElement>(null);
  const check = validateLayoutName(text, m);
  const input = () => formRef.current?.querySelector('input') ?? null;

  useEffect(() => {
    input()?.select();
  }, []);

  const title = prompt.kind === 'create' ? m.layout.menu.newTitle : m.layout.menu.renameTitle;
  const description =
    prompt.kind === 'create' ? m.layout.menu.newDescription : m.layout.menu.renameDescription;
  const action = prompt.kind === 'create' ? m.layout.menu.createAction : m.layout.menu.renameAction;

  return (
    <Dialog.Content
      className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(400px,calc(100vw-32px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        input()?.focus();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Dialog.Title className="text-body font-semibold">{title}</Dialog.Title>
        <Dialog.Description className="text-text-secondary">{description}</Dialog.Description>
      </div>
      <form
        ref={formRef}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (check.ok && !busy) onSubmit(prompt, check.value);
        }}
      >
        <TextField
          label={m.layout.menu.nameLabel}
          value={text}
          onChange={(event) => setText(cutName(event.target.value))}
          error={text.length > 0 && !check.ok ? check.message : null}
          autoComplete="off"
        />
        {prompt.error == null ? null : <StatusMessage tone="error">{prompt.error}</StatusMessage>}
        <div className="flex justify-end gap-2">
          <Dialog.Close asChild>
            <Button>{m.common.cancel}</Button>
          </Dialog.Close>
          <Button tone="prominent" submit busy={busy} disabled={!check.ok}>
            {action}
          </Button>
        </div>
      </form>
    </Dialog.Content>
  );
}

/** Toolbar layout switcher and CRUD menu. */
export function LayoutMenu() {
  const m = useMessages();
  const { session, state } = useLayoutSession();
  const [prompt, setPrompt] = useState<NamePromptState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    readonly id: EntityId;
    readonly name: string;
  } | null>(null);
  const active = state.active;
  if (active === null) return null;

  const triggerLabel = m.layout.menu.triggerLabel(active.name);

  const handleNameSubmit = async (current: NamePromptState, name: string) => {
    const ok =
      current.kind === 'create'
        ? (await session.createLayout(name)) !== null
        : await session.renameLayout(current.id, name);
    // The page's banner says why too, but behind the dialog.
    setPrompt(ok ? null : { ...current, error: session.getState().actionError });
  };

  const handleDeleteConfirm = async () => {
    if (deleteTarget === null) return;
    const ok = await session.deleteLayout(deleteTarget.id);
    if (ok) setDeleteTarget(null);
  };

  return (
    <>
      <Menu
        align="end"
        trigger={
          <ToolbarButton
            aria-label={triggerLabel}
            title={triggerLabel}
            disabled={state.busy}
            className="max-w-[180px]"
          >
            <LayoutDashboard size={16} aria-hidden className="shrink-0 text-text-secondary" />
            <span className="truncate">{active.name}</span>
            <ChevronDown size={14} aria-hidden className="shrink-0 text-text-secondary" />
          </ToolbarButton>
        }
      >
        <MenuHeading>{m.layout.menu.heading}</MenuHeading>
        {state.layouts.map((item) => {
          const isCurrent = item.id === active.id;
          return (
            <MenuItem
              key={item.id}
              onSelect={() => {
                void session.switchLayout(item.id);
              }}
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                {isCurrent ? <Check size={14} aria-hidden /> : null}
              </span>
              <span className="max-w-[220px] truncate" title={item.name}>
                {item.name}
              </span>
              <span className="ms-auto ps-4 text-caption text-text-tertiary">
                {m.layout.grid.chartCount(item.chartCount)}
              </span>
            </MenuItem>
          );
        })}
        <MenuSeparator />
        <MenuItem
          icon={<Plus size={14} aria-hidden />}
          onSelect={() => setPrompt({ kind: 'create', initial: '' })}
        >
          {m.layout.menu.newLayout}
        </MenuItem>
        <MenuItem
          icon={<Pencil size={14} aria-hidden />}
          onSelect={() => setPrompt({ kind: 'rename', id: active.id, initial: active.name })}
        >
          {m.layout.menu.renameLayout}
        </MenuItem>
        <MenuItem
          icon={<Copy size={14} aria-hidden />}
          onSelect={() => {
            void session.duplicateLayout(active.id);
          }}
        >
          {m.layout.menu.duplicateLayout}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<Trash2 size={14} aria-hidden />}
          destructive
          onSelect={() => setDeleteTarget({ id: active.id, name: active.name })}
        >
          {m.layout.menu.deleteLayout}
        </MenuItem>
      </Menu>

      <LayoutNameDialog
        prompt={prompt}
        busy={state.busy}
        onCancel={() => setPrompt(null)}
        onSubmit={(current, name) => void handleNameSubmit(current, name)}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={m.layout.menu.deleteTitle}
        message={deleteTarget === null ? '' : m.layout.menu.deleteMessage(deleteTarget.name)}
        action={m.common.delete}
        destructive
        busy={state.busy}
        onAction={() => void handleDeleteConfirm()}
      />
    </>
  );
}
