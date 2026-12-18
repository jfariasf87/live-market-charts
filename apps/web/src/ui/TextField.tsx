// Ported from DegenView src/ui/kit/field.rs (`field`, the reveal eye) (GPL-3.0-only).
// A labelled text field. A secret's field has an eye that shows what was typed; a field that cannot
// take its value says why in a line under it, which assistive technology reads with the field.
import { Eye, EyeOff } from 'lucide-react';
import { type InputHTMLAttributes, type ReactNode, useId, useState } from 'react';
import { useMessages } from '../i18n/index.ts';
import { cx } from './cx.ts';
import { StatusMessage } from './StatusMessage.tsx';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'type'> {
  readonly label: string;
  /** What to type, under the field while nothing is wrong. */
  readonly hint?: ReactNode;
  /** Why the value cannot be used, under the field instead of the hint. */
  readonly error?: string | null;
  /** A password or a key: typed hidden, with an eye to show it. */
  readonly secret?: boolean;
  readonly type?: 'text' | 'email' | 'url' | 'search' | 'number';
}

/** A labelled field. */
export function TextField({
  label,
  hint,
  error,
  secret = false,
  type = 'text',
  className,
  ...rest
}: TextFieldProps) {
  const m = useMessages();
  const id = useId();
  const [shown, setShown] = useState(false);
  const note = `${id}-note`;
  const failing = error !== undefined && error !== null && error !== '';
  const hasNote = failing || hint !== undefined;
  let inputType: string = type;
  if (secret) inputType = shown ? 'text' : 'password';
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-body text-text-secondary">
        {label}
      </label>
      <div
        className={cx(
          'flex h-8 items-center rounded-md border bg-surface coarse:h-11',
          failing ? 'border-down' : 'border-card-border focus-within:border-selected-stroke',
        )}
      >
        <input
          {...rest}
          id={id}
          type={inputType}
          aria-invalid={failing || undefined}
          aria-describedby={hasNote ? note : undefined}
          spellCheck={secret ? false : rest.spellCheck}
          autoCapitalize={secret ? 'off' : rest.autoCapitalize}
          className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-text outline-none placeholder:text-text-tertiary"
        />
        {secret ? (
          <button
            type="button"
            onClick={() => setShown((value) => !value)}
            aria-label={shown ? m.common.hide : m.common.show}
            aria-pressed={shown}
            className="flex h-full w-8 items-center justify-center text-text-secondary hover:text-text coarse:w-11"
          >
            {shown ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
          </button>
        ) : null}
      </div>
      {failing ? (
        <StatusMessage tone="error" id={note}>
          {error}
        </StatusMessage>
      ) : hint === undefined ? null : (
        <StatusMessage id={note}>{hint}</StatusMessage>
      )}
    </div>
  );
}
