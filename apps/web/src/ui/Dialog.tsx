// Ported from DegenView src/ui/kit/confirm.rs and src/ui/kit/dialog/mod.rs (`confirm`,
// `Dialog::destructive`) (GPL-3.0-only).
// A dialog asking to confirm an action: a title, the message, then Cancel and the action at the
// bottom right. A destructive one has its action in red and Cancel focused, so Enter does not
// destroy. It floats, so it has a shadow.
import { Dialog } from 'radix-ui';
import type { ReactNode } from 'react';
import { useMessages } from '../i18n/index.ts';
import { Button } from './Button.tsx';

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly message: ReactNode;
  /** The action's words: "Sign out", "Delete". */
  readonly action: string;
  readonly onAction: () => void;
  readonly destructive?: boolean;
  readonly busy?: boolean;
}

/** A confirmation. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  message,
  action,
  onAction,
  destructive = false,
  busy = false,
}: ConfirmDialogProps) {
  const m = useMessages();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content
          className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(400px,calc(100vw-32px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float"
          onOpenAutoFocus={(event) => {
            if (!destructive) return;
            // Cancel takes the focus, so Enter never destroys.
            event.preventDefault();
            const content = event.currentTarget as HTMLElement;
            content.querySelector<HTMLButtonElement>('[data-cancel]')?.focus();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Dialog.Title className="text-body font-semibold">{title}</Dialog.Title>
            <Dialog.Description className="text-text-secondary">{message}</Dialog.Description>
          </div>
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button data-cancel="">{m.common.cancel}</Button>
            </Dialog.Close>
            <Button tone={destructive ? 'destructive' : 'prominent'} busy={busy} onClick={onAction}>
              {action}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
