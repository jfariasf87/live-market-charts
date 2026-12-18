// Ported from DegenView src/ui/settings/card.rs (`StatusMessage`) (GPL-3.0-only).
// A line under the field or the button it is about: why a value cannot be used, or how an action
// went (ui-style.md, Pages have no bar and no Save button). Red only for a failure.
import type { ReactNode } from 'react';
import { cx } from './cx.ts';

export interface StatusMessageProps {
  readonly tone?: 'neutral' | 'error' | 'success';
  readonly id?: string;
  readonly children: ReactNode;
}

const TONES = { neutral: 'text-text-secondary', error: 'text-down', success: 'text-up' } as const;

/** A status line. A failure is announced to assistive technology as it appears. */
export function StatusMessage({ tone = 'neutral', id, children }: StatusMessageProps) {
  return (
    <p
      id={id}
      role={tone === 'error' ? 'alert' : undefined}
      className={cx('text-caption', TONES[tone])}
    >
      {children}
    </p>
  );
}
