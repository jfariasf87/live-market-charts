// A line across the top of the page for something true of the whole app: the connection is not
// secure, the server is being reconnected to. Flat, the width of the content, with its own action
// and, when it can be put away, a close button.
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMessages } from '../i18n/index.ts';
import { cx } from './cx.ts';

export interface BannerProps {
  readonly icon?: ReactNode;
  readonly tone?: 'neutral' | 'caution';
  readonly children: ReactNode;
  readonly action?: ReactNode;
  /** Shows a close button that calls it. */
  readonly onDismiss?: () => void;
}

/** A banner. */
export function Banner({ icon, tone = 'neutral', children, action, onDismiss }: BannerProps) {
  const m = useMessages();
  return (
    <div
      role="status"
      className={cx(
        'flex min-h-9 items-center gap-2 border-b border-separator bg-chrome px-3 py-1.5',
        tone === 'caution' ? 'text-text' : 'text-text-secondary',
      )}
    >
      {icon === undefined ? null : (
        <span
          className={cx('shrink-0', tone === 'caution' ? 'text-caution' : 'text-text-secondary')}
        >
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1">{children}</div>
      {action}
      {onDismiss === undefined ? null : (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={m.common.dismiss}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
        >
          <X size={16} aria-hidden />
        </button>
      )}
    </div>
  );
}
