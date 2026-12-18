// Ported from DegenView src/ui/kit/button.rs (`push_button`, `neutral_button`,
// `destructive_sheet_button`) (GPL-3.0-only).
// Buttons are neutral, never blue (ui-style.md, Buttons): a plain bezel, a prominent plate for a
// page's main action (near-white on dark, near-black on light), red only for what destroys. A busy
// button shows the candle indicator in its text colour and takes no press. On a touch screen every
// button is at least 44 px tall and wide, an icon alone included.
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cx } from './cx.ts';
import { LoadingIndicator } from './LoadingIndicator.tsx';

export const BUTTON_TONES = ['plain', 'prominent', 'destructive', 'quiet'] as const;
export type ButtonTone = (typeof BUTTON_TONES)[number];

const TONES: Readonly<Record<ButtonTone, string>> = {
  plain: 'bg-control text-text border border-card-border hover:bg-card-hover',
  prominent: 'bg-text text-background border border-transparent hover:opacity-90',
  destructive: 'bg-control text-down border border-card-border hover:bg-card-hover',
  quiet:
    'bg-transparent text-text-secondary border border-transparent hover:bg-hover hover:text-text',
};

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  readonly tone?: ButtonTone;
  /** `large` for a sheet's or a page's main action. */
  readonly size?: 'regular' | 'large';
  /** Submits its form; default is a plain button. */
  readonly submit?: boolean;
  /** Working: the candle indicator, and no press. */
  readonly busy?: boolean;
  /** A bare icon before the label. */
  readonly icon?: ReactNode;
}

/** A button. */
export function Button({
  tone = 'plain',
  size = 'regular',
  submit = false,
  busy = false,
  icon,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={submit ? 'submit' : 'button'}
      disabled={disabled === true || busy}
      aria-busy={busy || undefined}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-md px-3 font-medium select-none',
        'transition-colors disabled:cursor-default disabled:opacity-50 coarse:min-h-11 coarse:min-w-11',
        size === 'large' ? 'h-9 px-4' : 'h-7',
        TONES[tone],
        busy && 'disabled:opacity-100',
        className,
      )}
    >
      {busy ? <LoadingIndicator size={14} color="currentColor" /> : icon}
      {children}
    </button>
  );
}
