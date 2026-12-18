// Dialogs for creating, renaming, and deleting scripts in the Pine library.
import type { ScriptSummary, ScriptType } from '@md/protocol/pine';
import { Dialog } from 'radix-ui';
import { type FormEvent, useEffect, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { validateScriptName } from './templates.ts';

export interface NewScriptDialogProps {
  readonly open: boolean;
  readonly busy: boolean;
  readonly serverError: string | null;
  readonly existing: readonly ScriptSummary[];
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreate: (name: string, kind: ScriptType) => void;
}

export function NewScriptDialog({
  open,
  busy,
  serverError,
  existing,
  onOpenChange,
  onCreate,
}: NewScriptDialogProps) {
  const m = useMessages();
  const d = m.pineEditor.dialogs;
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ScriptType>('indicator');
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setKind('indicator');
      setSubmitted(false);
    }
  }, [open]);

  const validation = validateScriptName(name, existing, undefined, m);
  const fieldError =
    submitted && !validation.ok
      ? validation.message
      : name.trim().length > 0 && !validation.ok
        ? validation.message
        : null;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!validation.ok) return;
    onCreate(validation.value, kind);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(420px,calc(100vw-32px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float">
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-body font-semibold">{d.newTitle}</Dialog.Title>
            <Dialog.Description className="text-text-secondary">
              {d.newDescription}
            </Dialog.Description>
          </div>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <span className="text-body text-text-secondary">{d.kindLabel}</span>
              <Segmented<ScriptType>
                label={d.kindLabel}
                value={kind}
                onChange={setKind}
                options={[
                  { value: 'indicator', label: m.pineEditor.kinds.indicator },
                  { value: 'strategy', label: m.pineEditor.kinds.strategy },
                  { value: 'library', label: m.pineEditor.kinds.library },
                ]}
              />
            </div>
            <TextField
              label={d.nameLabel}
              placeholder={d.namePlaceholder}
              value={name}
              onChange={(event) => setName(event.target.value)}
              error={fieldError}
              autoFocus
            />
            {serverError === null ? null : (
              <StatusMessage tone="error">{serverError}</StatusMessage>
            )}
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button>{m.common.cancel}</Button>
              </Dialog.Close>
              <Button tone="prominent" submit busy={busy}>
                {d.createAction}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface RenameScriptDialogProps {
  readonly script: ScriptSummary | null;
  readonly busy: boolean;
  readonly serverError: string | null;
  readonly existing: readonly ScriptSummary[];
  readonly onOpenChange: (open: boolean) => void;
  readonly onRename: (script: ScriptSummary, nextName: string) => void;
}

export function RenameScriptDialog({
  script,
  busy,
  serverError,
  existing,
  onOpenChange,
  onRename,
}: RenameScriptDialogProps) {
  const m = useMessages();
  const d = m.pineEditor.dialogs;
  const [name, setName] = useState('');
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (script !== null) {
      setName(script.name);
      setSubmitted(false);
    }
  }, [script]);

  const validation = validateScriptName(name, existing, script?.id, m);
  const fieldError =
    submitted && !validation.ok
      ? validation.message
      : name.trim().length > 0 && !validation.ok
        ? validation.message
        : null;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (script === null || !validation.ok) return;
    onRename(script, validation.value);
  };

  return (
    <Dialog.Root open={script !== null} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(420px,calc(100vw-32px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float">
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-body font-semibold">{d.renameTitle}</Dialog.Title>
            <Dialog.Description className="text-text-secondary">
              {d.renameDescription(script?.name ?? '')}
            </Dialog.Description>
          </div>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <TextField
              label={d.newNameLabel}
              value={name}
              onChange={(event) => setName(event.target.value)}
              error={fieldError}
              autoFocus
            />
            {serverError === null ? null : (
              <StatusMessage tone="error">{serverError}</StatusMessage>
            )}
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button>{m.common.cancel}</Button>
              </Dialog.Close>
              <Button tone="prominent" submit busy={busy}>
                {d.renameAction}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface DeleteScriptDialogProps {
  readonly script: ScriptSummary | null;
  readonly busy: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: (script: ScriptSummary) => void;
}

export function DeleteScriptDialog({
  script,
  busy,
  onOpenChange,
  onConfirm,
}: DeleteScriptDialogProps) {
  const m = useMessages();
  const d = m.pineEditor.dialogs;
  return (
    <ConfirmDialog
      open={script !== null}
      onOpenChange={onOpenChange}
      title={d.deleteTitle}
      message={script === null ? '' : d.deleteMessage(script.name)}
      action={m.common.delete}
      destructive
      busy={busy}
      onAction={() => {
        if (script !== null) onConfirm(script);
      }}
    />
  );
}
