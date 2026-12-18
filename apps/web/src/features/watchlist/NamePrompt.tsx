// Ported from DegenView src/ui/watchlist/sidebar/modals.rs (`prompt_window`) (GPL-3.0-only).
// The sheet that names a list or a section: its title, the line under it, one field holding the
// current name (selected, so typing replaces it), then Cancel and the action. The action waits for
// a name the list would take (`Watchlist::validated`); a longer paste is cut, not refused.
import { validateWatchlistName } from '@md/core/watchlist';
import { MAX_WATCHLIST_NAME_CHARS } from '@md/protocol/watchlist';
import { Dialog } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { type Prompt, promptConfirm, promptMessage, promptTitle } from './model.ts';

/** `text` cut to the most characters a name holds, counting as DegenView does (code points). */
function cut(text: string): string {
  const chars = [...text];
  return chars.length > MAX_WATCHLIST_NAME_CHARS
    ? chars.slice(0, MAX_WATCHLIST_NAME_CHARS).join('')
    : text;
}

/** The name prompt for `prompt`, open while there is one. */
export function NamePrompt({
  prompt,
  onCancel,
  onCommit,
}: {
  readonly prompt: Prompt | null;
  readonly onCancel: () => void;
  /** The name as the list stores it (whitespace collapsed). */
  readonly onCommit: (prompt: Prompt, name: string) => void;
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
        {prompt === null ? null : <PromptSheet prompt={prompt} onCommit={onCommit} />}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PromptSheet({
  prompt,
  onCommit,
}: {
  readonly prompt: Prompt;
  readonly onCommit: (prompt: Prompt, name: string) => void;
}) {
  const m = useMessages();
  const [text, setText] = useState(prompt.text);
  const form = useRef<HTMLFormElement>(null);
  const valid = validateWatchlistName(text);
  const field = () => form.current?.querySelector('input') ?? null;
  useEffect(() => {
    // The current name is selected, so typing replaces it.
    form.current?.querySelector('input')?.select();
  }, []);
  return (
    <Dialog.Content
      className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(400px,calc(100vw-32px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        field()?.focus();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Dialog.Title className="text-body font-semibold">
          {promptTitle(prompt.kind, m)}
        </Dialog.Title>
        <Dialog.Description className="text-text-secondary">
          {promptMessage(prompt.kind, m)}
        </Dialog.Description>
      </div>
      <form
        ref={form}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid.ok) onCommit(prompt, valid.value);
        }}
      >
        <TextField
          label={m.watchlist.prompts.nameLabel}
          value={text}
          onChange={(event) => setText(cut(event.target.value))}
          autoComplete="off"
        />
        <div className="flex justify-end gap-2">
          <Dialog.Close asChild>
            <Button>{m.common.cancel}</Button>
          </Dialog.Close>
          <Button tone="prominent" submit disabled={!valid.ok}>
            {promptConfirm(prompt.kind, m)}
          </Button>
        </div>
      </form>
    </Dialog.Content>
  );
}
